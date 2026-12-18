"""Multilingual & noisy retail feedback preprocessing and store locality resolution."""
from __future__ import annotations

import re
from typing import Iterable
import pandas as pd

RETAIL_ABBR = {
    "frzr": "freezer",
    "grn": "goods receipt note stock delivery",
    "oos": "out of stock",
    "fefo": "expiry rotate fefo",
    "sm": "store manager",
    "amc": "area manager visit",
    "mrp": "mrp price tag",
    "pmt": "payment",
    "txn": "transaction",
    "cust": "customer",
    "pls": "please",
    "plz": "please",
    "yday": "yesterday",
    "qty": "quantity",
    "wt": "weight",
    "veg": "vegetables",
    "ac": "aircon ac",
    "q": "queue",
}

LANGUAGE_MARKS = {
    "hinglish": {
        "hai", "nahi", "nhi", "kaam", "bahut", "bohot", "mein", "karo", "band",
        "ganda", "raha", "rahi", "gaya", "gaye", "hua", "zyada", "kya", "paise",
        "paisa", "dudh", "saaman", "saman", "khatam", "beemar", "khalla", "kharab",
    },
    "tamil": {
        "illa", "illai", "romba", "seri", "enna", "panna", "iruku", "irukku",
        "sariyilla", "seiyala", "pannala", "aayiduchu", "aagiduchu", "azhugi",
        "azhugudhu", "theern", "thappana", "porul", "nandri", "thalaivali",
    },
    "marathi": {
        "aahe", "ahe", "khup", "nahiye", "kay", "zala", "zali", "kara", "nit",
        "hoti", "madhe", "honar", "kadhi", "sampla", "rikama", "sadle", "chhan",
        "vait", "chukicha", "bighadle",
    },
}

ANGRY_EMOJI_RE = re.compile(r"[\U0001F620-\U0001F624\U0001F92C\U0001F44E\U0001F644\U0001F612\U0001F61E\U0001F62D]")
POS_EMOJI_RE = re.compile(r"[\U0001F44D\U0001F60A\U0001F60D\U0001F525\u2764\u2B50\U0001F389\U0001F64F]")
OTHER_EMOJI_RE = re.compile(r"[\U0001F300-\U0001FAFF\u2600-\u27BF\uFE0F]")
MULTI_CHAR_RE = re.compile(r"(.)\1{2,}")
AGENT_CUSTOMER_SPLIT = re.compile(r"(?:\bAgent\s*:|\bCustomer\s*:)", re.I)

# Boilerplate call-centre agent lines that add no issue signal
AGENT_BOILERPLATE_RE = re.compile(
    r"(?:thank you calling saffron|welcome to saffron|namaskar saffron|namaste saffron|"
    r"how may i help|may i assist|aapki kya madad|aapli kay madat|kay madat karu|"
    r"registered mobile|order number please|order number share|bill number share|"
    r"48 ghante mein call|48 tasaat call|raised it with the concerned|"
    r"store team ko escalate|escalate pannitten|complaint raise keli|complaint raise kar di)",
    re.I,
)


def collapse_stretches(token: str) -> str:
    """Collapse expressive repetitions (>=3 repeated chars) down to double/single while preserving valid words."""
    return MULTI_CHAR_RE.sub(r"\1\1", token)


def extract_customer_focus(text: str, channel: str) -> str:
    """For call transcripts, return mostly the Customer statements plus non-boilerplate Agent notes."""
    if channel != "call_centre_ticket":
        return text
    if "Customer:" not in text and "customer:" not in text.lower():
        return AGENT_BOILERPLATE_RE.sub(" ", text)
    parts = re.split(r"(Customer:|Agent:)", text, flags=re.I)
    kept: list[str] = []
    role = "unknown"
    for p in parts:
        pl = p.strip().lower()
        if pl == "customer:":
            role = "customer"
        elif pl == "agent:":
            role = "agent"
        elif p.strip():
            if role == "customer":
                kept.append(p.strip())
            elif role != "agent" or not AGENT_BOILERPLATE_RE.search(p):
                cleaned = AGENT_BOILERPLATE_RE.sub(" ", p).strip()
                if cleaned:
                    kept.append(cleaned)
    joined = " ".join(kept).strip()
    return joined if joined else text


def detect_language_tag(tokens: Iterable[str]) -> str:
    tok_set = set(tokens)
    scores = {lang: len(tok_set & marks) for lang, marks in LANGUAGE_MARKS.items()}
    best_lang, best_hits = max(scores.items(), key=lambda kv: kv[1])
    if best_hits >= 1:
        return best_lang
    return "english"


def normalize_for_nlp(text: str, channel: str = "") -> tuple[str, str, dict[str, int]]:
    """
    Returns (full_normalized_text, focus_normalized_text, meta_flags).
    Preserves raw retail terms (frzr, GRN, OOS, FEFO, SM, AMC) and injects normalized cues.
    """
    raw = text or ""
    angry_cnt = len(ANGRY_EMOJI_RE.findall(raw))
    pos_cnt = len(POS_EMOJI_RE.findall(raw))
    inaudible = 1 if "[inaudible]" in raw.lower() else 0
    has_phone_tag = 1 if "[phone]" in raw.lower() or "[redacted]" in raw.lower() else 0
    has_currency = 1 if re.search(r"\brs\.?\s*\d+|\₹\s*\d+", raw, re.I) else 0
    has_number = 1 if re.search(r"\b\d+\b", raw) else 0
    has_qmark = 1 if "?" in raw else 0
    has_excl = 1 if "!" in raw else 0

    def _clean(s: str) -> str:
        s = ANGRY_EMOJI_RE.sub(" _emoangry_ ", s)
        s = POS_EMOJI_RE.sub(" _emopos_ ", s)
        s = OTHER_EMOJI_RE.sub(" ", s)
        s = re.sub(r"\[inaudible\]", " _inaudible_ ", s, flags=re.I)
        s = re.sub(r"\[(phone|redacted)\]", " _redacted_ ", s, flags=re.I)
        s = s.lower()
        s = re.sub(r"[^a-z0-9_'\s%₹-]", " ", s)
        out_tokens: list[str] = []
        for tok in s.split():
            if len(tok) > 3 and not tok.startswith("_"):
                tok = collapse_stretches(tok)
            out_tokens.append(tok)
            if tok in RETAIL_ABBR:
                out_tokens.extend(RETAIL_ABBR[tok].split())
        return " ".join(out_tokens)

    full_norm = _clean(raw)
    focus_raw = extract_customer_focus(raw, channel)
    focus_norm = _clean(focus_raw)
    lang = detect_language_tag(focus_norm.split())
    flags = {
        "angry_emoji": int(angry_cnt > 0),
        "pos_emoji": int(pos_cnt > 0),
        "inaudible": inaudible,
        "has_redacted": has_phone_tag,
        "has_currency": has_currency,
        "has_number": has_number,
        "has_qmark": has_qmark,
        "has_excl": has_excl,
        "lang_" + lang: 1,
    }
    return full_norm, focus_norm, flags


def extract_locality_from_name(store_name: str) -> str:
    """Matches evaluate.py's exact rule: store_name.split(' ', 2)[2].lower()."""
    parts = str(store_name).strip().split(" ", 2)
    return parts[2].strip().lower() if len(parts) >= 3 else str(store_name).strip().lower()


def build_locality_index(stores_df: pd.DataFrame) -> tuple[re.Pattern[str] | None, dict[str, str]]:
    """Compile a single longest-match-first regex union over all store localities."""
    loc_to_sid: dict[str, str] = {}
    ambiguous_locs: set[str] = set()
    for r in stores_df.itertuples(index=False):
        sid = str(r.store_id).strip()
        loc = extract_locality_from_name(str(r.store_name))
        if not sid or len(loc) < 3:
            continue
        norm_loc = re.sub(r"\s+", " ", loc.lower())
        if norm_loc in loc_to_sid and loc_to_sid[norm_loc] != sid:
            ambiguous_locs.add(norm_loc)
        else:
            loc_to_sid[norm_loc] = sid
    for amb in ambiguous_locs:
        loc_to_sid.pop(amb, None)
    if not loc_to_sid:
        return None, {}
    ordered = sorted(loc_to_sid.keys(), key=lambda s: (-len(s), s))
    alt = "|".join(re.sub(r"\\ +", r"\\s+", re.escape(loc)) for loc in ordered)
    rx = re.compile(rf"(?:^|[^a-z0-9])({alt})(?:$|[^a-z0-9])", re.I)
    return rx, loc_to_sid


def infer_store_ids(fb_df: pd.DataFrame, stores_df: pd.DataFrame) -> pd.Series:
    """Returns effective store_id (original when present, else unambiguous text locality match)."""
    raw_sid = fb_df["store_id"].fillna("").astype(str).str.strip()
    rx, loc_to_sid = build_locality_index(stores_df)
    if rx is None:
        return raw_sid
    texts = fb_df["text"].fillna("").astype(str).str.lower().tolist()
    resolved: list[str] = []
    for sid, txt in zip(raw_sid.tolist(), texts):
        if sid:
            resolved.append(sid)
            continue
        m = rx.search(txt)
        if not m:
            resolved.append("")
        else:
            matched_loc = re.sub(r"\s+", " ", m.group(1).lower())
            resolved.append(loc_to_sid.get(matched_loc, ""))
    return pd.Series(resolved, index=fb_df.index, dtype=str)
