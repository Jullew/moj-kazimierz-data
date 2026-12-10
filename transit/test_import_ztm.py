from datetime import date
import unittest

from import_ztm import active_services, validate_service


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.today = date(2026, 12, 10)
        self.calendar = {
            "weekday": {"startDate": "20261208", "endDate": "20261218", "thursday": True, "friday": True}
        }

    def test_expired_or_nonrunning_service_blocks_publication(self):
        with self.assertRaises(RuntimeError):
            validate_service({"weekday"}, self.calendar, {}, date(2026, 12, 19))
        with self.assertRaises(RuntimeError):
            validate_service({"weekday"}, self.calendar, {("weekday", "20261211"): 2}, self.today)

    def test_calendar_exceptions_are_respected(self):
        validate_service({"weekday"}, self.calendar, {}, self.today)
        exceptions = {("weekday", "20261210"): 2, ("extra", "20261210"): 1}
        self.assertEqual(active_services({"weekday", "extra"}, self.calendar, exceptions, self.today), {"extra"})
        validate_service({"weekday", "extra"}, self.calendar, exceptions, self.today)
