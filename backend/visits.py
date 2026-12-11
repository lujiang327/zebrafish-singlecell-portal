"""Anonymous daily page counts and durable daily ntfy delivery."""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import logging
import os
import secrets
import sqlite3
import threading
import time
from contextlib import contextmanager
from datetime import datetime, timedelta
from ipaddress import ip_address
from pathlib import Path
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

LOGGER = logging.getLogger(__name__)


class VisitStore:
    def __init__(self, path: Path, timezone: str = "America/Detroit"):
        self.location_attribution = ""
        self.path = path
        self.timezone = ZoneInfo(timezone)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE IF NOT EXISTS visits (
                    day TEXT NOT NULL, page TEXT NOT NULL, visitor TEXT NOT NULL,
                    views INTEGER NOT NULL DEFAULT 1, PRIMARY KEY(day, page, visitor)
                );
                CREATE TABLE IF NOT EXISTS events (
                    day TEXT NOT NULL, event TEXT NOT NULL, PRIMARY KEY(day, event)
                );
                CREATE TABLE IF NOT EXISTS notifications (
                    day TEXT PRIMARY KEY, sent INTEGER NOT NULL DEFAULT 0,
                    lease_until REAL NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS visit_locations (
                    day TEXT NOT NULL, visitor TEXT NOT NULL, location TEXT NOT NULL,
                    PRIMARY KEY(day, visitor)
                );
            """)
            db.execute("INSERT OR IGNORE INTO settings VALUES ('secret', ?)", (secrets.token_hex(32),))
            self.secret = db.execute("SELECT value FROM settings WHERE key='secret'").fetchone()[0].encode()

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=30)
        try:
            with db:
                yield db
        finally:
            db.close()

    def today(self, now: datetime | None = None) -> str:
        return (now or datetime.now(self.timezone)).astimezone(self.timezone).date().isoformat()

    def record(self, page: str, visitor_id: str, event_id: str, now: datetime | None = None, *, location: str | None = None):
        day = self.today(now)
        visitor = hmac.new(self.secret, f"{day}:{visitor_id}".encode(), hashlib.sha256).hexdigest()
        with self.connect() as db:
            inserted = db.execute("INSERT OR IGNORE INTO events VALUES (?, ?)", (day, event_id)).rowcount
            if inserted:
                db.execute("""INSERT INTO visits VALUES (?, ?, ?, 1)
                    ON CONFLICT(day, page, visitor) DO UPDATE SET views=views+1""", (day, page, visitor))
                if location:
                    db.execute("INSERT OR IGNORE INTO visit_locations VALUES (?, ?, ?)", (day, visitor, location))

    def report(self, day: str) -> dict:
        with self.connect() as db:
            total = db.execute("SELECT COALESCE(SUM(views),0), COUNT(DISTINCT visitor) FROM visits WHERE day=?", (day,)).fetchone()
            pages = db.execute("SELECT page, SUM(views), COUNT(*) FROM visits WHERE day=? GROUP BY page ORDER BY page", (day,)).fetchall()
            locations = db.execute("""SELECT location, COUNT(*) FROM visit_locations WHERE day=?
                GROUP BY location ORDER BY COUNT(*) DESC, location""", (day,)).fetchall()
        return {"day": day, "timezone": str(self.timezone), "views": total[0], "visitors": total[1],
                "locations": [{"location": name, "visitors": count} for name, count in locations],
                "pages": [{"page": page, "views": views, "visitors": visitors} for page, views, visitors in pages]}

    def send_pending(self, send, titles: dict[str, str], now: datetime | None = None):
        today = self.today(now)
        with self.connect() as db:
            days = [row[0] for row in db.execute("SELECT DISTINCT day FROM visits WHERE day < ? ORDER BY day", (today,))]
        for day in days:
            # A lease prevents simultaneous API workers from publishing the same report.
            with self.connect() as db:
                db.execute("INSERT OR IGNORE INTO notifications(day) VALUES (?)", (day,))
                claimed = db.execute("UPDATE notifications SET lease_until=? WHERE day=? AND sent=0 AND lease_until <= ?",
                                     (time.time() + 120, day, time.time())).rowcount
            if not claimed:
                continue
            report = self.report(day)
            lines = [f"{day} ({self.timezone})", f"Website: {report['visitors']} unique browsers, {report['views']} page views"]
            for page in report["pages"]:
                lines.append(f"{titles.get(page['page'], page['page'])}: {page['visitors']} unique browsers, {page['views']} views")
            locations = report["locations"]
            if locations:
                lines.append("Approximate visitor locations")
                for entry in locations[:8]:
                    lines.append(f"{entry['location']} - {entry['visitors']}")
                other = sum(entry["visitors"] for entry in locations[8:])
                if other:
                    lines.append(f"Other locations - {other}")
                unknown = report["visitors"] - sum(entry["visitors"] for entry in locations)
                if unknown > 0:
                    lines.append(f"Location unavailable - {unknown}")
                if self.location_attribution:
                    lines.append(self.location_attribution)
            try:
                send("Single Cell Portal - daily views", "\n".join(lines))
            except Exception:
                LOGGER.exception("Daily visit notification failed for %s; will retry", day)
                with self.connect() as db:
                    db.execute("UPDATE notifications SET lease_until=0 WHERE day=?", (day,))
                break
            with self.connect() as db:
                db.execute("UPDATE notifications SET sent=1, lease_until=0 WHERE day=?", (day,))
            LOGGER.info("Sent daily visit report for %s", day)

    def prune(self, retention_days: int = 90):
        cutoff = (datetime.now(self.timezone).date() - timedelta(days=retention_days)).isoformat()
        with self.connect() as db:
            for table in ("visits", "events", "notifications", "visit_locations"):
                db.execute(f"DELETE FROM {table} WHERE day < ?", (cutoff,))


def open_city_database():
    path = os.getenv("VISIT_GEOIP_DB")
    if not path:
        return None
    try:
        import maxminddb
    except ImportError:
        LOGGER.warning("MaxMind DB reader is unavailable. Visits will still be counted.")
        return None
    try:
        return maxminddb.open_database(path)
    except (maxminddb.InvalidDatabaseError, OSError, ValueError):
        LOGGER.warning("GeoIP database could not be opened. Visits will still be counted.")
        return None


def lookup_location(reader, host: str | None) -> str | None:
    if reader is None or not host:
        return None
    try:
        address = ip_address(host)
        address = getattr(address, "ipv4_mapped", None) or address
        if not address.is_global or address.is_multicast:
            return None
        record = reader.get(str(address)) or {}
    except (OSError, ValueError, RuntimeError):
        return None
    country = record.get("country", {}).get("iso_code")
    if not country:
        return None
    city = record.get("city", {}).get("names", {}).get("en")
    return f"{city}, {country}" if city else country


def publish_ntfy(title: str, message: str):
    headers = {"Title": title, "Content-Type": "text/plain; charset=utf-8"}
    if os.getenv("NTFY_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['NTFY_TOKEN']}"
    request = Request(os.environ["NTFY_TOPIC_URL"], data=message.encode("utf-8"), headers=headers, method="POST")
    with urlopen(request, timeout=10) as response:
        response.read()


def reporter(store: VisitStore, stop: threading.Event, titles: dict[str, str]):
    while not stop.is_set():
        try:
            if os.getenv("NTFY_TOPIC_URL"):
                store.send_pending(publish_ntfy, titles)
            store.prune()
        except Exception:
            LOGGER.exception("Visit reporting cycle failed")
        stop.wait(60)


def configured_store() -> VisitStore:
    default_path = Path(__file__).resolve().parents[1] / "data" / "analytics" / "visits.sqlite3"
    return VisitStore(Path(os.getenv("VISIT_DB_PATH", str(default_path))), os.getenv("VISIT_TIMEZONE", "America/Detroit"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Read daily website view counts (does not send notifications).")
    parser.add_argument("--date", help="YYYY-MM-DD; defaults to today")
    args = parser.parse_args()
    store = configured_store()
    print(json.dumps(store.report(args.date or store.today()), indent=2))
