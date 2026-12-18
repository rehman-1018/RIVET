"""Hybrid multilingual 33-class issue, severity, and actionability classifier (pure NumPy + Pandas)."""
from __future__ import annotations

import re
from collections import Counter
import numpy as np
import pandas as pd

from preprocess import infer_store_ids, normalize_for_nlp

ISSUE_CLASSES = [f"IT{i:02d}" for i in range(1, 31)] + ["NI01", "NI02", "NI03"]
NON_ISSUE_SET = {"NI01", "NI02", "NI03"}
DIGITAL_ROUTABLE = {f"IT{i:02d}" for i in range(23, 30)}
SEVERITY_LEVELS = ["low", "medium", "high", "critical"]
SEV_RANK = {s: i for i, s in enumerate(SEVERITY_LEVELS)}

# Actual harm / emergency cues matching R5 annotation guideline for critical severity
CRITICAL_HARM_RE = re.compile(
    r"\b(?:hospital\w*|sick|food\s*poison\w*|poisoning|injur\w*|stitch\w*|doctor\w*|"
    r"allergic\s*reaction|reaction|rash\w*|anaphyl\w*|swelling|vomit\w*|diarrh\w*|"
    r"stomach\s*(?:infection|pain|upset)|pot\s*bighad\w*|potala\s*infection|"
    r"beemar\w*|bimar\w*|vaanthi|aajari|assault\w*|molest\w*|threaten\w*|fainted|"
    r"electric\s*shock|electrocut\w*|short\s*circuit|sparking|gas\s*leak|fire\b|smoke\b|"
    r"collapse\w*|ceiling\s*fell|knife|weapon|stampede|bleed\w*|fractur\w*|fell\s*down)\b",
    re.I,
)
NEGATION_WINDOW_RE = re.compile(r"\b(?:no|not|never|without|nobody|zero|nahi|nhi|illa)\s+$", re.I)

CHANNELS = ["online_review", "in_app", "staff_shift_note", "call_centre_ticket"]

# Multilingual domain cues derived from R5 taxonomy definitions & code-mixed vocabulary
ISSUE_CUES: list[tuple[str, re.Pattern[str]]] = [
    ("IT01", re.compile(r"\b(?:queue|line|slow billing|counters? open|wait(?:ed|ing)? \d+|lamb[aei] line|\bq\b)", re.I)),
    ("IT02", re.compile(r"\b(?:understaff\w*|short of staff|absent|nobody (?:on|in|at|to)|no (?:one|staff) (?:in|to|at)|koi nahi|yaarum illa|staff kam)\b", re.I)),
    ("IT03", re.compile(r"\b(?:shrug|ignore[ds]?|unhelpful|poorly trained|did not know|attitude|taraf dekha nahi)\b", re.I)),
    ("IT04", re.compile(r"\b(?:abus\w*|gaali|shivya|thitt\w*|harass\w*|shout\w*|chilla\w*|orad\w*|badtameez\w*|uddhat|thief|chor|thirudan|cheat\w*|dhok[ah]|misbehav\w*|aggressive|push(?:ed|ing)?)\b", re.I)),
    ("IT05", re.compile(r"\b(?:salary|sambalam|pagar|weekly off|incentive|overtime|uniform|shift allowance)\b", re.I)),
    ("IT06", re.compile(r"\b(?:cockroach|karappan|jhur|\brats?\b|chuh\w*|undir|\beli\b|flies|makkhi|mashya|pest\w*|filth\w*|unhygien\w*|hygiene|washroom|toilet smell|badbu|naatram|ghaan)\b", re.I)),
    ("IT07", re.compile(r"\b(?:carton|clutter|untidy|messy?|bikhr\w*|pasara|kalanju|trolley|unlabelled shelf|aisle block)\b", re.I)),
    ("IT08", re.compile(r"\b(?:wet floor|geela|fisal|vazhuk|ghasar|slip(?:ped|pery)?|loose wire|exposed wir\w*|shock|current|sparking|heavy\s*smoke|gas\s*leak|fire\b|collapse\w*|ceiling\s*fell|fire exit|falling stock|broken glass|no caution)\b", re.I)),
    ("IT09", re.compile(r"\b(?:roof leak|water leak|drip(?:ping)?|seepage|seelan|ceiling|chhat|tapak|ozhug|bucket)\b", re.I)),
    ("IT10", re.compile(r"\b(?:freez\w*|frzr|chiller|cold.?chain|thaw\w*|melt\w*|pighal|urugi|vitalun|not cool|warm milk|curd sour|14 degrees)\b", re.I)),
    ("IT11", re.compile(r"\b(?:aircon|\bac\b|lift|escalator|weighing scale|card machine|pos down|billing machine|lights?\b|printer|no cooling ac)\b", re.I)),
    ("IT12", re.compile(r"\b(?:carry bag|paper bag|plastic bag|bag charge|packing|packed under|Rs ?15.*bag)\b", re.I)),
    ("IT13", re.compile(r"\b(?:parking|ramp|closed early|opened late|store timing|shut before|entry exit)\b", re.I)),
    ("IT14", re.compile(r"\b(?:out of stock|\boos\b|empty shel\w*|khaali|kaali|rikam\w*|khatam|theern|sampla|restock|stock nahi)\b", re.I)),
    ("IT15", re.compile(r"\b(?:rotten|stale|sade|sadle|azhug\w*|baasi|shila|black inside|fungus|spoiled fruit|tomato|banana)\b", re.I)),
    ("IT16", re.compile(r"\b(?:expir\w*|use.?by|\bfefo\b|past expiry|old stock|purana date)\b", re.I)),
    ("IT17", re.compile(r"\b(?:worm|insect|keed\w*|puzhu|kide|stone|pathar|dagad|kankar|glass piece|kaanch|lohe ka tukda|metal|pin|plastic piece|hair strand|baal|mudi|foreign object)\b", re.I)),
    ("IT18", re.compile(r"\b(?:allerg\w*|ingredient|veg dot|non.?veg mark|eggless|sesame|peanut|nut free|gluten|label mismatch|declared)\b", re.I)),
    ("IT19", re.compile(r"\b(?:shelf price|shelf tag|price tag|bill price mismatch|mrp|overcharg\w*|rate alag|tag showed)\b", re.I)),
    ("IT20", re.compile(r"\b(?:bogo|buy 1|promo\w*|offer not|discount not|% off|combo offer)\b", re.I)),
    ("IT21", re.compile(r"\b(?:saffron select|saffron kitchen|own brand|private label|half empty packet)\b", re.I)),
    ("IT22", re.compile(r"\b(?:assortment|limited range|variety|please keep|rakho|vechu kudunga|do not carry|no sugar.?free|jain products)\b", re.I)),
    ("IT23", re.compile(r"\b(?:delivery delay|missed slot|late deliver|slot|next morning|order still not delivered)\b", re.I)),
    ("IT24", re.compile(r"\b(?:missing item|wrong item|galat saman|thappana porul|chukicha saaman|substitut\w*|instead of)\b", re.I)),
    ("IT25", re.compile(r"\b(?:leaking|leaked|crushed|broken egg|toot\w*|udanj|futl\w*|torn pack|spilled delivery)\b", re.I)),
    ("IT26", re.compile(r"\b(?:app crash|not opening|login|logout|\botp\b|search bug|cart bug|bekaar app)\b", re.I)),
    ("IT27", re.compile(r"\b(?:money debited|amount deducted|payment fail|kat gaye|cut aay|katle|upi fail|double debit|order failed)\b", re.I)),
    ("IT28", re.compile(r"\b(?:refund|return not processed|money back|waapas)\b", re.I)),
    ("IT29", re.compile(r"\b(?:loyalty|saffron rewards|points|coupon|voucher)\b", re.I)),
    ("IT30", re.compile(r"\b(?:scanned twice|double scan|do baar|rendu dhadava|don vela|wrong weight|vajan|wazan|billed \d+ kg|extra in bill)\b", re.I)),
    ("NI01", re.compile(r"\b(?:great store|awesome|love saffron|friendly staff|helpful|thank u|thank you|accha|nalla|chhan|taarif)\b", re.I)),
    ("NI02", re.compile(r"\b(?:when will you open|handover done|all ok|question|just checking|fyi)\b", re.I)),
    ("NI03", re.compile(r"\b(?:earn \d+|click link|telegram|crypto|loan offer|youtube channel|asdf|subscribe now)\b", re.I)),
]


def _extract_doc_terms(focus_norm: str, full_norm: str) -> Counter[str]:
    counts: Counter[str] = Counter()
    words = focus_norm.split()
    for w in words:
        counts["W:" + w] += 2
        if len(w) >= 3 and not w.startswith("_"):
            padded = f"<{w}>"
            for n in (3, 4):
                for i in range(len(padded) - n + 1):
                    counts["C:" + padded[i : i + n]] += 1
    for i in range(len(words) - 1):
        counts["B:" + words[i] + "_" + words[i + 1]] += 2
    if full_norm != focus_norm:
        for w in set(full_norm.split()):
            counts["F:" + w] += 1
    return counts


class Vectorizer:
    """Sublinear TF-IDF over word unigrams/bigrams + char_wb 3-4-grams + metadata + bilingual cues."""

    def __init__(self, max_text_features: int = 5500, min_df: int = 2) -> None:
        self.max_text_features = max_text_features
        self.min_df = min_df
        self.vocab: dict[str, int] = {}
        self.idf: np.ndarray = np.empty(0, dtype=np.float32)
        self.meta_cols: list[str] = [
            *(f"ch_{c}" for c in CHANNELS),
            "r_missing", "r_1", "r_2", "r_3", "r_4", "r_5", "r_low", "r_high",
            "has_raw_store", "has_eff_store", "len_short", "len_med", "len_long",
            "angry_emoji", "pos_emoji", "inaudible", "has_redacted", "has_currency",
            "has_number", "has_qmark", "has_excl",
            "lang_hinglish", "lang_tamil", "lang_marathi", "lang_english",
            *(f"cue_{cid}" for cid, _ in ISSUE_CUES),
        ]

    def _prepare_docs(self, df: pd.DataFrame, eff_store: pd.Series) -> tuple[list[Counter[str]], np.ndarray]:
        texts = df["text"].fillna("").astype(str).tolist()
        chans = df["channel"].fillna("").astype(str).tolist()
        ratings = df["rating"].fillna("").astype(str).tolist()
        raw_stores = df["store_id"].fillna("").astype(str).str.strip().tolist()
        eff_stores = eff_store.fillna("").astype(str).str.strip().tolist()

        term_list: list[Counter[str]] = []
        meta = np.zeros((len(df), len(self.meta_cols)), dtype=np.float32)
        col_idx = {c: i for i, c in enumerate(self.meta_cols)}

        for i, (txt, ch, rt, rs, es) in enumerate(zip(texts, chans, ratings, raw_stores, eff_stores)):
            full_norm, focus_norm, flags = normalize_for_nlp(txt, ch)
            term_list.append(_extract_doc_terms(focus_norm, full_norm))

            if f"ch_{ch}" in col_idx:
                meta[i, col_idx[f"ch_{ch}"]] = 1.0
            if rt == "":
                meta[i, col_idx["r_missing"]] = 1.0
            else:
                try:
                    rv = int(float(rt))
                    if 1 <= rv <= 5:
                        meta[i, col_idx[f"r_{rv}"]] = 1.0
                        if rv <= 2:
                            meta[i, col_idx["r_low"]] = 1.0
                        elif rv >= 4:
                            meta[i, col_idx["r_high"]] = 1.0
                except ValueError:
                    meta[i, col_idx["r_missing"]] = 1.0
            if rs:
                meta[i, col_idx["has_raw_store"]] = 1.0
            if es:
                meta[i, col_idx["has_eff_store"]] = 1.0
            tlen = len(txt.strip())
            if tlen <= 45:
                meta[i, col_idx["len_short"]] = 1.0
            elif tlen <= 130:
                meta[i, col_idx["len_med"]] = 1.0
            else:
                meta[i, col_idx["len_long"]] = 1.0
            for k, v in flags.items():
                if k in col_idx:
                    meta[i, col_idx[k]] = float(v)
            for cid, rx in ISSUE_CUES:
                if rx.search(txt):
                    meta[i, col_idx[f"cue_{cid}"]] = 1.0
        return term_list, meta

    def fit(self, df: pd.DataFrame, eff_store: pd.Series) -> "Vectorizer":
        term_list, _ = self._prepare_docs(df, eff_store)
        df_cnt: Counter[str] = Counter()
        for c in term_list:
            df_cnt.update(c.keys())
        n_docs = len(df)
        max_df_cnt = int(0.85 * n_docs)
        kept = [
            (tok, cnt)
            for tok, cnt in df_cnt.items()
            if self.min_df <= cnt <= max_df_cnt
        ]
        # Rank by sub-preference for word/bigram informative tokens & balanced df
        kept.sort(key=lambda kv: (-kv[1], kv[0]))
        kept = kept[: self.max_text_features]
        self.vocab = {tok: idx for idx, (tok, _) in enumerate(kept)}
        self.idf = np.array(
            [np.log((1.0 + n_docs) / (1.0 + cnt)) + 1.0 for _, cnt in kept],
            dtype=np.float32,
        )
        return self

    def transform(self, df: pd.DataFrame, eff_store: pd.Series) -> tuple[np.ndarray, np.ndarray]:
        term_list, meta = self._prepare_docs(df, eff_store)
        n = len(term_list)
        v = len(self.vocab)
        X_txt = np.zeros((n, v), dtype=np.float32)
        vocab = self.vocab
        idf = self.idf
        for i, counts in enumerate(term_list):
            for tok, tf in counts.items():
                j = vocab.get(tok)
                if j is not None:
                    X_txt[i, j] = (1.0 + np.log(tf)) * idf[j]
        norms = np.linalg.norm(X_txt, axis=1, keepdims=True)
        norms = np.where(norms > 1e-8, norms, 1.0)
        X_txt /= norms
        return X_txt, meta


def _softmax(logits: np.ndarray) -> np.ndarray:
    z = logits - np.max(logits, axis=1, keepdims=True)
    e = np.exp(z)
    return e / np.sum(e, axis=1, keepdims=True)


def _fit_softmax_adamw(
    X: np.ndarray,
    y_idx: np.ndarray,
    n_classes: int,
    l2: float = 2e-4,
    lr: float = 0.06,
    epochs: int = 85,
    batch_size: int = 256,
    balance_power: float = 0.45,
    seed: int = 42,
) -> tuple[np.ndarray, np.ndarray]:
    rng = np.random.default_rng(seed)
    n, d = X.shape
    W = np.zeros((d, n_classes), dtype=np.float32)
    b = np.zeros(n_classes, dtype=np.float32)

    counts = np.bincount(y_idx, minlength=n_classes).astype(np.float32)
    counts = np.maximum(counts, 1.0)
    cls_weights = ((n / (n_classes * counts)) ** balance_power).astype(np.float32)
    cls_weights /= np.mean(cls_weights)
    sample_w = cls_weights[y_idx]

    mW = np.zeros_like(W)
    vW = np.zeros_like(W)
    mb = np.zeros_like(b)
    vb = np.zeros_like(b)
    beta1, beta2, eps = 0.9, 0.999, 1e-8
    step = 0

    for ep in range(epochs):
        perm = rng.permutation(n)
        cur_lr = lr * (0.5 * (1.0 + np.cos(np.pi * ep / max(epochs, 1))))
        for start in range(0, n, batch_size):
            idx = perm[start : start + batch_size]
            xb = X[idx]
            yb = y_idx[idx]
            wb = sample_w[idx]
            probs = _softmax(xb @ W + b)
            grad_logits = probs
            grad_logits[np.arange(len(yb)), yb] -= 1.0
            grad_logits *= wb[:, None]
            scale = 1.0 / np.sum(wb)
            gW = (xb.T @ grad_logits) * scale + l2 * W
            gb = np.sum(grad_logits, axis=0) * scale

            step += 1
            mW = beta1 * mW + (1 - beta1) * gW
            vW = beta2 * vW + (1 - beta2) * (gW * gW)
            mb = beta1 * mb + (1 - beta1) * gb
            vb = beta2 * vb + (1 - beta2) * (gb * gb)
            mW_hat = mW / (1 - beta1**step)
            vW_hat = vW / (1 - beta2**step)
            mb_hat = mb / (1 - beta1**step)
            vb_hat = vb / (1 - beta2**step)

            W -= cur_lr * mW_hat / (np.sqrt(vW_hat) + eps)
            b -= cur_lr * mb_hat / (np.sqrt(vb_hat) + eps)
    return W, b


class ComplementNB:
    """Complement Naive Bayes on non-negative TF-IDF features (fast matrix training)."""

    def __init__(self, n_classes: int, alpha: float = 0.35) -> None:
        self.n_classes = n_classes
        self.alpha = alpha
        self.weights: np.ndarray = np.empty(0, dtype=np.float32)

    def fit(self, X_nonneg: np.ndarray, y_idx: np.ndarray) -> "ComplementNB":
        _, d = X_nonneg.shape
        class_sum = np.zeros((self.n_classes, d), dtype=np.float32)
        for c in range(self.n_classes):
            mask = y_idx == c
            if np.any(mask):
                class_sum[c] = np.sum(X_nonneg[mask], axis=0)
        total = np.sum(class_sum, axis=0, keepdims=True)
        comp = total - class_sum + self.alpha
        comp_sum = np.sum(comp, axis=1, keepdims=True)
        w = -np.log(comp / comp_sum)
        w = w - np.mean(w, axis=1, keepdims=True)
        # L2 normalize each class vector as recommended in Rennie et al. (2003)
        norms = np.linalg.norm(w, axis=1, keepdims=True)
        norms = np.where(norms > 1e-8, norms, 1.0)
        self.weights = (w / norms).T.astype(np.float32)
        return self

    def predict_proba(self, X_nonneg: np.ndarray, temp: float = 6.0) -> np.ndarray:
        return _softmax((X_nonneg @ self.weights) * temp)


def has_unnegated_harm(text: str) -> bool:
    t = text or ""
    for m in CRITICAL_HARM_RE.finditer(t):
        prefix = t[max(0, m.start() - 28) : m.start()]
        if not NEGATION_WINDOW_RE.search(prefix):
            return True
    return False


class R5Classifier:
    """End-to-end pure NumPy + Pandas classifier for R5 (issue_type_id, severity, actionable)."""

    MODEL_VERSION = "rivet-r5-hybrid-v1"

    def __init__(self) -> None:
        self.vec = Vectorizer(max_text_features=5500, min_df=2)
        self.cnb = ComplementNB(n_classes=len(ISSUE_CLASSES), alpha=0.35)
        self.W_issue = np.empty(0, dtype=np.float32)
        self.b_issue = np.empty(0, dtype=np.float32)
        self.W_sev = np.empty(0, dtype=np.float32)
        self.b_sev = np.empty(0, dtype=np.float32)
        self.W_act = np.empty(0, dtype=np.float32)
        self.b_act = np.empty(0, dtype=np.float32)
        self.issue_idx = {c: i for i, c in enumerate(ISSUE_CLASSES)}
        self.floor_by_issue: dict[str, str] = {}
        self.act_threshold = 0.46
        self.cnb_blend = 0.20
        self.issue_temp = 1.0

    def fit(self, train_df: pd.DataFrame, tax_df: pd.DataFrame, stores_df: pd.DataFrame) -> "R5Classifier":
        """Expects merged train dataframe containing text, channel, rating, store_id, issue_type_id, severity, actionable."""
        self.floor_by_issue = dict(zip(tax_df.index.astype(str), tax_df["policy_severity_floor"].astype(str)))
        eff_store = infer_store_ids(train_df, stores_df)

        self.vec.fit(train_df, eff_store)
        X_txt, meta = self.vec.transform(train_df, eff_store)
        X_all = np.hstack([X_txt, meta * 0.55]).astype(np.float32)

        y_issue = np.array([self.issue_idx[c] for c in train_df["issue_type_id"]], dtype=np.int64)
        self.W_issue, self.b_issue = _fit_softmax_adamw(
            X_all, y_issue, len(ISSUE_CLASSES), l2=3e-4, lr=0.075, epochs=60, batch_size=512, balance_power=0.45, seed=42
        )
        self.cnb.fit(X_txt, y_issue)

        p_issue = self._issue_probs(X_txt, X_all)
        floor_feats = self._floor_features(train_df["issue_type_id"].tolist())
        X_sev = np.hstack([X_txt, meta * 0.55, p_issue, floor_feats]).astype(np.float32)
        y_sev = np.array([SEV_RANK[s] for s in train_df["severity"]], dtype=np.int64)
        self.W_sev, self.b_sev = _fit_softmax_adamw(
            X_sev, y_sev, len(SEVERITY_LEVELS), l2=4e-4, lr=0.07, epochs=50, batch_size=512, balance_power=0.25, seed=43
        )

        # Actionability trained on IT01..IT30 rows so classifier learns true specificity + routability
        it_mask = (~train_df["issue_type_id"].isin(NON_ISSUE_SET)).to_numpy()
        routable = (
            (eff_store.str.len() > 0) | train_df["issue_type_id"].isin(DIGITAL_ROUTABLE)
        ).astype(np.float32).to_numpy()[:, None]
        X_act = np.hstack([X_txt[it_mask], meta[it_mask] * 0.55, p_issue[it_mask], routable[it_mask]]).astype(np.float32)
        y_act = train_df.loc[it_mask, "actionable"].astype(int).to_numpy(dtype=np.int64)
        self.W_act, self.b_act = _fit_softmax_adamw(
            X_act, y_act, 2, l2=5e-4, lr=0.07, epochs=50, batch_size=512, balance_power=0.15, seed=44
        )
        return self

    def _issue_probs(self, X_txt: np.ndarray, X_all: np.ndarray) -> np.ndarray:
        p_lr = _softmax(X_all @ self.W_issue + self.b_issue)
        p_nb = self.cnb.predict_proba(X_txt, temp=6.0)
        p = (1.0 - self.cnb_blend) * p_lr + self.cnb_blend * p_nb
        if self.issue_temp != 1.0:
            log_p = np.log(np.clip(p, 1e-7, 1.0)) / float(self.issue_temp)
            p = _softmax(log_p)
        return p

    def _floor_features(self, issue_ids: list[str]) -> np.ndarray:
        f = np.zeros((len(issue_ids), 4), dtype=np.float32)
        for i, iid in enumerate(issue_ids):
            fl = self.floor_by_issue.get(iid, "low")
            f[i, SEV_RANK.get(fl, 0)] = 1.0
            if iid in NON_ISSUE_SET:
                f[i, 3] = 1.0
        return f

    def predict_df(self, df: pd.DataFrame, stores_df: pd.DataFrame, batch_size: int = 5000) -> pd.DataFrame:
        pred_df, _ = self.predict_df_with_probs(df, stores_df, batch_size=batch_size)
        return pred_df

    def predict_df_with_probs(
        self, df: pd.DataFrame, stores_df: pd.DataFrame, batch_size: int = 5000
    ) -> tuple[pd.DataFrame, np.ndarray]:
        eff_store = infer_store_ids(df, stores_df)
        n = len(df)
        out_issue = np.empty(n, dtype=object)
        out_sev = np.empty(n, dtype=object)
        out_act = np.zeros(n, dtype=int)
        out_conf = np.zeros(n, dtype=np.float32)
        all_probs = np.zeros((n, len(ISSUE_CLASSES)), dtype=np.float32)

        texts = df["text"].fillna("").astype(str).tolist()
        raw_sids = df["store_id"].fillna("").astype(str).str.strip().tolist()
        eff_sids = eff_store.tolist()

        for start in range(0, n, batch_size):
            end = min(n, start + batch_size)
            chunk = df.iloc[start:end]
            chunk_eff = eff_store.iloc[start:end]
            X_txt, meta = self.vec.transform(chunk, chunk_eff)
            X_all = np.hstack([X_txt, meta * 0.55]).astype(np.float32)

            p_issue = self._issue_probs(X_txt, X_all)
            all_probs[start:end] = p_issue
            best_i = np.argmax(p_issue, axis=1)
            conf_i = p_issue[np.arange(len(best_i)), best_i]
            pred_issues = [ISSUE_CLASSES[j] for j in best_i]

            floor_feats = self._floor_features(pred_issues)
            X_sev = np.hstack([X_txt, meta * 0.55, p_issue, floor_feats]).astype(np.float32)
            p_sev = _softmax(X_sev @ self.W_sev + self.b_sev)

            routable = np.array(
                [
                    1.0 if (eff_sids[start + k] or pred_issues[k] in DIGITAL_ROUTABLE) else 0.0
                    for k in range(len(pred_issues))
                ],
                dtype=np.float32,
            )[:, None]
            X_act = np.hstack([X_txt, meta * 0.55, p_issue, routable]).astype(np.float32)
            p_act = _softmax(X_act @ self.W_act + self.b_act)[:, 1]

            for k, iid in enumerate(pred_issues):
                g = start + k
                out_issue[g] = iid
                out_conf[g] = float(conf_i[k])
                txt = texts[g]

                if iid in NON_ISSUE_SET:
                    out_sev[g] = "low"
                    out_act[g] = 0
                    continue

                floor = self.floor_by_issue.get(iid, "low")
                floor_r = SEV_RANK.get(floor, 0)
                probs = p_sev[k]
                # Enforce exact policy annotation rules observed on R5 taxonomy:
                # 1. Severity >= policy_severity_floor
                # 2. Critical reserved for high-floor issues with harm/emergency cues (or overwhelming critical prob)
                if has_unnegated_harm(txt):
                    sev_idx = 3
                elif floor == "high":
                    sev_idx = 3 if probs[3] >= 0.55 else 2
                elif floor == "medium":
                    sev_idx = 2 if probs[2] > probs[1] else 1
                else:
                    # low floor: non-harm issues stay below critical
                    sub = probs[:3]
                    sev_idx = int(np.argmax(sub))
                    sev_idx = max(sev_idx, floor_r)

                out_sev[g] = SEVERITY_LEVELS[sev_idx]

                can_route = bool(raw_sids[g] or eff_sids[g] or (iid in DIGITAL_ROUTABLE))
                out_act[g] = 1 if (can_route and p_act[k] >= self.act_threshold) else 0

        return (
            pd.DataFrame(
                {
                    "feedback_id": df["feedback_id"].values,
                    "issue_type_id": out_issue,
                    "severity": out_sev,
                    "actionable": out_act,
                    "confidence": np.round(out_conf, 4),
                    "inferred_store_id": eff_sids,
                }
            ),
            all_probs,
        )
