#!/usr/bin/env python3
"""Build a compact, offline GTFS subset for Kazimierz Gorniczy stops."""

import csv
import io
import json
import re
import unicodedata
import urllib.request
from urllib.parse import urlparse
import zipfile
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "transit" / "ztm-schedule.json"
PACKAGE_API = (
    "https://otwartedane.metropoliagzm.pl/api/3/action/package_show"
    "?id=rozklady-jazdy-i-lokalizacja-przystankow-gtfs-wersja-rozszerzona"
)
SOURCE_URL = "https://otwartedane.metropoliagzm.pl/dataset/rozklady-jazdy-i-lokalizacja-przystankow-gtfs-wersja-rozszerzona"
PREFIX = "kazimierz gorniczy"


def normalize(value: str) -> str:
    value = unicodedata.normalize("NFKD", unicodedata.normalize("NFKC", value))
    value = "".join(ch for ch in value if not unicodedata.combining(ch))
    return re.sub(r"\s+", " ", value).strip().casefold()


def read_csv(archive: zipfile.ZipFile, filename: str):
    with archive.open(filename) as raw:
        yield from csv.DictReader(io.TextIOWrapper(raw, encoding="utf-8-sig", newline=""))


def download(url: str) -> bytes:
    def official(value):
        parsed = urlparse(value)
        return parsed.scheme == "https" and parsed.hostname == "otwartedane.metropoliagzm.pl"

    if not official(url):
        raise RuntimeError("Unexpected ZTM feed URL")
    request = urllib.request.Request(
        url, headers={"User-Agent": "MojKazimierzDataEngine/0.1 (ZTM GTFS import)"}
    )
    with urllib.request.urlopen(request, timeout=90) as response:
        if not official(response.geturl()):
            raise RuntimeError("Unexpected ZTM feed redirect")
        limit = 50 * 1024 * 1024
        data = response.read(limit + 1)
        if len(data) > limit:
            raise RuntimeError("ZTM feed exceeds size limit")
        return data


def active_services(used, calendars, exceptions, day):
    day_key = day.strftime("%Y%m%d")
    weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[day.weekday()]
    active = set()
    for key in used:
        exception = exceptions.get((key, day_key))
        cal = calendars.get(key)
        if exception == 1 or (exception != 2 and cal and cal["startDate"] <= day_key <= cal["endDate"] and cal[weekday]):
            active.add(key)
    return active


def validate_service(used, calendars, exceptions, today: date):
    for day in (today, today + timedelta(days=1)):
        if not active_services(used, calendars, exceptions, day):
            raise RuntimeError(f"No valid Kazimierz Górniczy bus service for {day}; retaining the previous feed")


def main() -> None:
    package = json.loads(download(PACKAGE_API))
    if not package.get("success"):
        raise RuntimeError("Official ZTM GTFS catalogue request failed")
    resources = [
        resource
        for resource in package["result"]["resources"]
        if resource.get("format", "").upper() == "ZIP"
    ]
    if not resources:
        raise RuntimeError("No official GTFS ZIP resources were published")

    stops: dict[str, dict] = {}
    departures: dict[tuple, dict] = {}
    calendars: dict[str, dict] = {}
    exceptions: dict[tuple[str, str], int] = {}
    resource_names: list[str] = []

    for resource in resources:
        name = resource["name"]
        resource_names.append(name)
        with zipfile.ZipFile(io.BytesIO(download(resource["url"]))) as archive:
            source_stops = list(read_csv(archive, "stops.txt"))
            by_id = {row["stop_id"]: row for row in source_stops}
            matched_parents = {
                row["stop_id"]
                for row in source_stops
                if normalize(row.get("stop_name", "")).startswith(PREFIX)
            }
            matched_ids = set(matched_parents)
            matched_ids.update(
                row["stop_id"]
                for row in source_stops
                if row.get("parent_station") in matched_parents
            )

            routes = {
                row["route_id"]: row
                for row in read_csv(archive, "routes.txt")
                if row.get("route_type") == "3"
            }
            trips = {
                row["trip_id"]: row
                for row in read_csv(archive, "trips.txt")
                if row.get("route_id") in routes
            }

            for row in read_csv(archive, "calendar.txt"):
                service_key = f"{name}:{row['service_id']}"
                calendars[service_key] = {
                    "serviceKey": service_key,
                    "monday": row["monday"] == "1",
                    "tuesday": row["tuesday"] == "1",
                    "wednesday": row["wednesday"] == "1",
                    "thursday": row["thursday"] == "1",
                    "friday": row["friday"] == "1",
                    "saturday": row["saturday"] == "1",
                    "sunday": row["sunday"] == "1",
                    "startDate": row["start_date"],
                    "endDate": row["end_date"],
                }

            exception_keys = set()
            for row in read_csv(archive, "calendar_dates.txt"):
                service_key = f"{name}:{row['service_id']}"
                exceptions[(service_key, row["date"])] = int(row["exception_type"])
                exception_keys.add(service_key)

            for row in read_csv(archive, "stop_times.txt"):
                trip = trips.get(row["trip_id"])
                stop_id = row["stop_id"]
                if trip is None or stop_id not in matched_ids:
                    continue
                route = routes[trip["route_id"]]
                stop_source = by_id[stop_id]
                service_key = f"{name}:{trip['service_id']}"
                if service_key not in calendars and service_key not in exception_keys:
                    continue

                stop_name = stop_source.get("stop_name", "").strip()
                if not stop_name and stop_source.get("parent_station"):
                    stop_name = by_id.get(stop_source["parent_station"], {}).get("stop_name", "")
                if not normalize(stop_name).startswith(PREFIX):
                    continue
                stops[stop_id] = {
                    "stopId": stop_id,
                    "name": stop_name,
                    "stopCode": stop_source.get("stop_code", ""),
                    "platform": None,
                    "parentStation": stop_source.get("parent_station") or None,
                    "locationType": stop_source.get("location_type") or None,
                }
                row_key = (
                    stop_id,
                    trip["trip_id"],
                    route["route_id"],
                    row["stop_sequence"],
                    row["departure_time"],
                    row.get("stop_headsign") or trip.get("trip_headsign", ""),
                )
                departure = departures.get(row_key)
                if departure is None:
                    departure = {
                        "stopId": stop_id,
                        "tripId": trip["trip_id"],
                        "stopSequence": int(row["stop_sequence"]),
                        "routeId": route["route_id"],
                        "line": route.get("route_short_name", ""),
                        "direction": row.get("stop_headsign") or trip.get("trip_headsign", ""),
                        "departureTime": row["departure_time"],
                        "serviceKeys": [],
                    }
                    departures[row_key] = departure
                if service_key not in departure["serviceKeys"]:
                    departure["serviceKeys"].append(service_key)

    if not stops or not departures:
        raise RuntimeError("ZTM feeds contained no valid bus services for the exact stop prefix")

    used = {key for departure in departures.values() for key in departure["serviceKeys"]}
    calendars = {key: value for key, value in calendars.items() if key in used}
    exceptions = {key: value for key, value in exceptions.items() if key[0] in used}
    minimum_date = min([c["startDate"] for c in calendars.values()] + [d for (_, d), kind in exceptions.items() if kind == 1])
    maximum_date = max([c["endDate"] for c in calendars.values()] + [d for (_, d), kind in exceptions.items() if kind == 1])
    today = datetime.now(ZoneInfo("Europe/Warsaw")).date()
    validate_service(used, calendars, exceptions, today)

    data = {
        "schemaVersion": 1,
        "generatedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": SOURCE_URL,
        "license": "CC BY (ZTM GZM open data catalogue)",
        "resourceNames": resource_names,
        "serviceDateRange": {"start": minimum_date, "end": maximum_date},
        "stops": sorted(stops.values(), key=lambda stop: (normalize(stop["name"]), stop["stopCode"])),
        "calendars": sorted(calendars.values(), key=lambda calendar: calendar["serviceKey"]),
        "exceptions": [
            {"serviceKey": key, "date": date, "type": kind}
            for (key, date), kind in sorted(exceptions.items())
        ],
        "departures": sorted(
            departures.values(),
            key=lambda item: (item["stopId"], item["departureTime"], item["line"]),
        ),
    }
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    try:
        previous = json.loads(OUTPUT.read_text(encoding="utf-8"))
        comparable = {key: value for key, value in data.items() if key != "generatedAt"}
        previous_comparable = {key: value for key, value in previous.items() if key != "generatedAt"}
        if comparable == previous_comparable:
            data["generatedAt"] = previous.get("generatedAt", data["generatedAt"])
    except (OSError, json.JSONDecodeError):
        pass
    temp = OUTPUT.with_suffix(".json.tmp")
    temp.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    temp.replace(OUTPUT)
    print(
        f"Wrote {len(data['stops'])} stops and {len(data['departures'])} departures "
        f"for {data['serviceDateRange']['start']}–{data['serviceDateRange']['end']} to {OUTPUT}"
    )


if __name__ == "__main__":
    main()

