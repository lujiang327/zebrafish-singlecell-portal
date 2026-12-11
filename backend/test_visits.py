import os
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

from backend.visits import VisitStore, lookup_location, publish_ntfy


class VisitTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "visits.sqlite3"
        self.store = VisitStore(self.path)
        self.now = datetime(2026, 10, 8, 14, tzinfo=ZoneInfo("America/Detroit"))
        self.next_day = datetime(2026, 10, 9, 0, 1, tzinfo=ZoneInfo("America/Detroit"))

    def test_views_and_unique_browsers_across_pages_and_restart(self):
        for page, visitor, event in [("study-list", "alice", "1"), ("zebrafish-singlecell", "alice", "2"),
                                      ("zebrafish-singlecell", "alice", "3"), ("zebrafish-singlecell", "bob", "4")]:
            self.store.record(page, visitor, event, self.now)
        report = VisitStore(self.path).report("2026-10-08")
        self.assertEqual((report["views"], report["visitors"]), (4, 2))
        study = next(row for row in report["pages"] if row["page"] == "zebrafish-singlecell")
        self.assertEqual((study["views"], study["visitors"]), (3, 2))
        with self.store.connect() as db:
            self.assertNotIn("alice", str(db.execute("SELECT * FROM visits").fetchall()))

    def test_concurrent_retries_count_once(self):
        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(lambda _: self.store.record("study-list", "alice", "same-event", self.now), range(12)))
        self.assertEqual(self.store.report("2026-10-08")["views"], 1)

    def test_timezone_and_daily_visitor_hash(self):
        utc = ZoneInfo("UTC")
        before = datetime(2026, 10, 9, 3, 59, tzinfo=utc)
        after = datetime(2026, 10, 9, 4, 1, tzinfo=utc)
        self.store.record("study-list", "alice", "1", before)
        self.store.record("study-list", "alice", "2", after)
        with self.store.connect() as db:
            rows = db.execute("SELECT day, visitor FROM visits ORDER BY day").fetchall()
        self.assertEqual([row[0] for row in rows], ["2026-10-08", "2026-10-09"])
        self.assertNotEqual(rows[0][1], rows[1][1])

    def test_only_completed_nonempty_days_send_and_survive_restart(self):
        send = Mock()
        self.store.send_pending(send, {}, self.next_day)
        send.assert_not_called()
        self.store.record("study-list", "alice", "1", self.now)
        self.store.send_pending(send, {}, self.now)
        send.assert_not_called()
        self.store.send_pending(send, {}, self.next_day)
        send.assert_called_once()
        self.assertIn("1 unique browsers, 1 page views", send.call_args.args[1])
        VisitStore(self.path).send_pending(send, {}, self.next_day)
        send.assert_called_once()

    def test_failed_delivery_is_retried(self):
        self.store.record("study-list", "alice", "1", self.now)
        send = Mock(side_effect=OSError("offline"))
        with self.assertLogs("backend.visits", level="ERROR"):
            self.store.send_pending(send, {}, self.next_day)
        send.side_effect = None
        self.store.send_pending(send, {}, self.next_day)
        self.assertEqual(send.call_count, 2)
        self.store.send_pending(send, {}, self.next_day)
        self.assertEqual(send.call_count, 2)

    def test_notification_counts_locations_once_per_browser(self):
        self.store.record("study-list", "alice", "1", self.now, location="Ann Arbor, US")
        self.store.record("zebrafish-singlecell", "alice", "2", self.now, location="Detroit, US")
        self.store.record("study-list", "bob", "3", self.now)
        send = Mock()
        self.store.send_pending(send, {}, self.next_day)
        message = send.call_args.args[1]
        self.assertIn("Ann Arbor, US - 1", message)
        self.assertIn("Location unavailable - 1", message)
        self.assertNotIn("Detroit, US", message)

    def test_lookup_uses_city_or_country_and_skips_private_addresses(self):
        reader = Mock()
        reader.get.return_value = {"city": {"names": {"en": "Ann Arbor"}}, "country": {"iso_code": "US"}}
        self.assertIsNone(lookup_location(reader, "192.168.0.1"))
        reader.get.assert_not_called()
        self.assertEqual(lookup_location(reader, "::ffff:8.8.8.8"), "Ann Arbor, US")
        reader.get.assert_called_once_with("8.8.8.8")
        reader.get.return_value = {"country": {"iso_code": "US"}}
        self.assertEqual(lookup_location(reader, "8.8.8.8"), "US")
        reader.get.return_value = None
        self.assertIsNone(lookup_location(reader, "8.8.8.8"))

    def test_two_reporters_claim_one_delivery(self):
        self.store.record("study-list", "alice", "1", self.now)
        send = Mock()
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda _: self.store.send_pending(send, {}, self.next_day), range(2)))
        send.assert_called_once()

    def test_ntfy_request_format_and_authentication(self):
        with patch.dict(os.environ, {"NTFY_TOPIC_URL": "https://ntfy.sh/lutest", "NTFY_TOKEN": "test-token"}):
            with patch("backend.visits.urlopen") as open_url:
                publish_ntfy("Daily views", "Website: 2 unique browsers, 3 page views")
        request = open_url.call_args.args[0]
        self.assertEqual(request.full_url, "https://ntfy.sh/lutest")
        self.assertEqual(request.get_method(), "POST")
        self.assertEqual(request.get_header("Authorization"), "Bearer test-token")
        self.assertEqual(request.data.decode(), "Website: 2 unique browsers, 3 page views")
        self.assertEqual(open_url.call_args.kwargs["timeout"], 10)

    def test_api_validates_and_logs_only_page_views(self):
        from fastapi.testclient import TestClient
        from backend.main import app
        settings = {"VISIT_DB_PATH": str(self.path), "NTFY_TOPIC_URL": "", "VISIT_TRACKING_ENABLED": "true"}
        view = {"page": "neurog2-retinal-reprogramming", "visitor_id": "11111111-1111-4111-8111-111111111111",
                "event_id": "22222222-2222-4222-8222-222222222222"}
        with patch.dict(os.environ, settings), TestClient(app) as client:
            self.assertEqual(client.get("/api/health").status_code, 200)
            self.assertEqual(client.post("/api/views", json=view).status_code, 204)
            self.assertEqual(client.post("/api/views", json=view).status_code, 204)
            self.assertEqual(client.post("/api/views", json={**view, "page": "invented-study"}).status_code, 422)
            self.assertEqual(client.post("/api/views", json={**view, "visitor_id": "invalid"}).status_code, 422)
            self.assertEqual(app.state.visits.report(app.state.visits.today())["views"], 1)
        settings["VISIT_TRACKING_ENABLED"] = "false"
        with patch.dict(os.environ, settings), TestClient(app) as client:
            self.assertEqual(client.post("/api/views", json=view).status_code, 204)
            self.assertIsNone(app.state.visits)


if __name__ == "__main__":
    unittest.main()
