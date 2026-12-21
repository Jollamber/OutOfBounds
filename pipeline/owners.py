"""Sort tax-roll owner names into federal, state, school, local, tribal or other.

County offices spell the same owner dozens of ways. Anything not recognised is
"other", which the app treats as private, so a miss never opens land to the public.
"""

import re

import pandas as pd


def clean(value):
    text = "" if value is None or pd.isna(value) else str(value)
    return re.sub(r"\s+", " ", text).strip()


# Companies, banks and churches whose names contain government-sounding words.
PRIVATE = re.compile(
    r"\b(L ?L ?C|L ?P|INC|LTD|CORP|CORPORATION|COMPANY|CO OP|REIT|INSURANCE|BANK|N A|NA|CHURCH|TEMPLE|MINISTRIES|BAPTIST"
    r"|FOUND|FOUNDA\w*|FNDN|PROPERTIES|INVESTMENTS|ESTATES|CHRISTIAN|ACADEMY|CATHOLIC|MONTESSORI|DAY SCHOOL)\b"
)
TRIBAL = re.compile(
    # Land the United States holds in trust here is held for the Mississippi Band of Choctaw Indians.
    r"^(USA|UNITED STATES)\b.* (IN ?)?TRUS(T|TEE|EE)\b|\bMBCI\b|\b(CHOCTAW INDIANS?|BAND OF CHOCTAWS?|INDIAN (RES\w*|TRUST|AFFAIRS|TRIBE|LANDS?)|TRIB(E|AL))\b"
)
FEDERAL = re.compile(
    r"^US$|^(USA|UNITED STATES?)\b"
    r"|^US (OF|GOV\w*|FOREST\w*|FISH|WILDLIFE|ARMY|AIR|NAVY|COAST GUARD|CORPS|POST\w*|DEPT|DEPARTMENT|NAT\w*|PARK|INTERIOR)\b"
    r"|^NATIONAL PARK SERV|\bNATIONAL FORESTS?\b|\bUS FOREST SERV|^(TENNESSEE VALLEY AUTHORITY|TVA)$"
)
SCHOOL = re.compile(r"\bSCHOOLS?\b|\bSCH (DIST|DST|DISTRICT|BD|BOARD|LAND)|\b(BOARD|BRD|BD) OF ED|\b(16TH|SIXTEENTH) SEC")
MS = r"(MISSISSIPP?I|MISS|MS)"
STATE = re.compile(
    rf"\bSTATE OF {MS}\b|^{MS} STATE (OF|HWY|HIGHWAY|H WAY|PARK|GAME)\b|^{MS} STATE$"
    rf"|^{MS} (DEPT|DEPARTMENT|HWY|HIGHWAY|TRANS|TRANSPORTATION|GAME|FORESTRY|WILDLIFE FISH)\b"
    rf"|^{MS} STATE \(OF\)|^(SECRETARY|SECTY|SEC) OF STATE\b|\bSTATE PARK$|^(DEPT OF )?WILDLIFE FISHERIES (AND )?PARKS\b"
    rf"|^{MS} (VALLEY )?STATE (UNIVERSITY|COLLEGE)\b|^UNIVERSITY OF {MS}\b|^ALCORN (A M|STATE)\b"
    r"|^STATE (BLDG COMM|FORESTRY|INSTITUTIONS|BOARD OF TRUSTEE)"
    r"|^(STATE|ST) (HWY|HIGHWAY|GAME|PARK|TAX COMM)|^(HWY|HIGHWAY)( STATE)? (DEPT|DEPARTMENT|COMM)|^STATE( LAND)?$|^MDWFP\b"
)
LOCAL = re.compile(
    r"\b(CITY|TOWN|VILLAGE) OF\b|\b(BOARD|BD) OF SUP(ERVISORS)?\b|\bLEVEE (BOARD|COMM|ROW)|\bBOARD OF LEVEE\b|\bHOUSING AUTHORITY\b"
    r"|^[A-Z]+( [A-Z]+)? CITY \(OF\)|^PAT HARRISON WATER ?WAY|\bCOMM(UNITY)? COLLEGE$"
    r"|^[A-Z]+( [A-Z]+)? COUNTY (ROADS?|R ?O ?W|ECONOMIC DEV\w*|UTILITY AUTHORITY|PORT)\b"
    r"|^[A-Z]+( [A-Z]+)? COUNTY( OF)?( (MS|MISS|MISSISSIPPI))?( ?\(.*)?$"
)


def owner_class(name):
    raw = clean(name).upper()
    if not raw:
        return "unknown"
    n = clean(re.sub(r"[^A-Z0-9() ]+", " ", raw))
    n = re.sub(r"\bU S A\b", "USA", n)
    n = re.sub(r"\bU S\b", "US", n)
    # Some counties put an X before the names of exempt owners.
    n = re.sub(r"^(X|THE) (?=\w\w)", "", n)
    # "Corp" is the Army's here, not a company's.
    n = re.sub(r"\bCORPS? (OF )?ENG\w*|(?<=ARMY MOBILE DIST )CORP\b", "CORPS", n)
    if TRIBAL.search(n):
        return "tribal"
    if PRIVATE.search(n):
        return "other"
    for label, pattern in (("federal", FEDERAL), ("school", SCHOOL), ("state", STATE), ("local", LOCAL)):
        if pattern.search(n):
            return label
    return "other"
