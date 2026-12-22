"""Turn a county's own parcel records into the same fields as the statewide file.

Every county names and formats its columns a little differently. Each rule below lists
the names seen so far, best first.
"""

import datetime
import re

import pandas as pd

from owners import clean

EARLIEST = "1900-01-01"


def words(value):
    """Clean text, treating a lone zero or dash as blank."""
    text = clean(value)
    return "" if re.fullmatch(r"[0.\-, ]*", text) else text


def number(value):
    """Clean text for a number that may arrive as 9.0."""
    return re.sub(r"\.0$", "", words(value))


def record_date(value, today=None):
    """Read a date stored as text, YYYYMMDD or milliseconds. Impossible dates become blank."""
    text = number(value)
    if not text:
        return ""
    try:
        if re.fullmatch(r"-?\d+(\.\d+)?(e\+?\d+)?", text, re.I):
            if re.fullmatch(r"(1[89]|20)\d{6}", text):
                day = datetime.datetime.strptime(text, "%Y%m%d").date()
            elif abs(float(text)) > 1e9:
                day = (datetime.datetime(1970, 1, 1) + datetime.timedelta(milliseconds=float(text))).date()
            else:
                return ""
        elif m := re.match(r"(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b", text):
            day = datetime.date(int(m[3]), int(m[1]), int(m[2]))
        elif m := re.match(r"(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)", text):
            day = datetime.date(int(m[1]), int(m[2]), int(m[3]))
        else:
            return ""
    except (ValueError, OverflowError):
        return ""
    iso = day.isoformat()
    return iso if EARLIEST < iso <= (today or datetime.date.today().isoformat()) else ""


def zipcode(value):
    digits = re.sub(r"\D", "", number(value))
    if len(digits) == 9:
        return digits[:5] if digits.endswith("0000") else f"{digits[:5]}-{digits[5:]}"
    return digits if digits.strip("0") else ""


class Record:
    """One parcel, with column names matched whatever their case."""

    def __init__(self, properties):
        self.values = {k.upper(): v for k, v in properties.items()}

    def first(self, *names, read=words):
        return next((v for n in names if (v := read(self.values.get(n)))), "")

    def all(self, *names, read=words):
        return [v for n in names if (v := read(self.values.get(n)))]


def section(r):
    combined = re.fullmatch(r"(\d+)-(\d+[NS]?)-(\d+[EW]?)", r.first("S_T_R"))
    parts = combined.groups() if combined else (
        r.first("SECTION", "SECTION_", "TR_SECTION", "SEC", read=number),
        r.first("TOWNSHIP", "TWN", read=number),
        r.first("RANGE", "RND", read=number),
    )
    # Some counties already write "T6N", and some a single digit.
    tidy = [re.sub(r"^(\d)(?!\d)", r"0\1", re.sub(r"^[STR]+(?=\d)", "", p.upper())) for p in parts]
    return "S{} T{} R{}".format(*tidy) if all(tidy) else ""


def normalize(properties):
    """The parcel fields the app shows, without the ones worked out from the shape."""
    r = Record(properties)
    city = r.first("CITY", "MAILING_CITY")
    state = r.first("STATE", "MAILING_STATE")
    place = ""
    if city:
        place = clean(f"{city}, {state} {r.first('ZIP', 'ZIPCODE', 'ZIP_CODE', 'MAILING_ZIP', read=zipcode)}").rstrip(",")
    # The first address line is often a second owner or "care of" name.
    lines = r.all("SECOND_OWNER", "IN_CARE_OF", "IN_CARE_OF_NAME", "ADDRESS1", "ADDRESS2", "ADDRESS3", "ADDRESS4", "ADDRESS5",
                  "MAILING_ADDRESS", "OWNER_ADDRESS", "ADDCALC")
    # Drop leftovers such as ",  00000", and a last line that only repeats the city.
    lines = [x for x in dict.fromkeys(lines) if re.search(r"[A-Za-z]", x) and not (city and x.upper().startswith(f"{city.upper()}, "))]

    street = r.first("PROP_STREET", "STREET")
    house = r.first("PROP_ADD_NUM", "STREET_NUM", read=number)
    site = re.sub(r"^0+( |$)", "", r.first("SITUS_ADDR", "FULL_ADDR", "PHYSICAL_ADDRESS", "PHYSICAL", "ADDRESS"))
    book = r.first("DEED_BOOK", "DEED_BOOK1", read=number)
    page = r.first("DEED_PAGE", "DEED_PAGE1", read=number)
    try:
        acres = round(float(r.first("TOTAL_AC", "DEEDED_AC", "APPRAISED_AC", "DEED_ACRE", "ACREAGE") or 0), 2)
    except ValueError:
        acres = 0.0
    return {
        "owner": r.first("OWNERNAME", "OWNER_NAME", "LAND_OWNER_NAME", "LAND_OWNER", "OWNERCALC", "NAME"),
        "addr1": lines[0] if lines else "",
        "addr2": ", ".join(lines[1:]),
        "city": place,
        "site": site or clean(f"{house} {street}"),
        "parcel": r.first("PARCEL_ID", "PARCEL_NUMBER", "PARCEL_NUM", "PIN"),
        "tax_acres": max(acres, 0.0),
        "legal": " ".join(r.all("LEGAL1", "LEGAL2", "LEGAL3", "LEGAL_DESC", "LEGAL_DESCRIPTION", "BREIF_LEGAL", "BRIEF_LEGAL")),
        "deed": f"{book} - {page}" if book and page else book,
        "deed_date": r.first("DEED_DATE", "SALE_DATE", read=record_date),
        "str": section(r),
        "changed": r.first("CHANG_DATE", "LAST_EDITED_DATE", read=record_date),
    }


def newest(dates, enough=5):
    """The latest date that at least a few records reach, so one typo can't set it."""
    found = sorted((d for d in dates if d), reverse=True)
    return found[enough - 1] if len(found) >= enough else ""


def comparable(name):
    """An owner name without the punctuation and spacing that differ between sources."""
    return re.sub(r"[^A-Z0-9]", "", clean(name).upper())


def parcel_key(value):
    return re.sub(r"[^A-Z0-9]", "", clean(value).upper()) if not pd.isna(value) else ""
