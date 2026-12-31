"""Small builders for the starter-course authoring modules (days_a, days_b)."""


def R(kind, question, answer, evidence, en, zh, wrong):
    """One authored reading item; evidence is [(paragraph id, excerpt)]."""
    return {
        "kind": kind,
        "question": question,
        "reference_answer": answer,
        "accepted_alternatives": [],
        "wrong_answers": [{"answer": a, "why_wrong_en": we, "why_wrong_zh": wz} for a, we, wz in wrong],
        "evidence": [{"segment": s, "excerpt": e} for s, e in evidence],
        "explanation_en": en,
        "explanation_zh": zh,
    }


def L(item_id, kind, question, answer, segments, evidence, en, zh):
    """One authored listening item (short answer); evidence is [(line number, excerpt)]."""
    return {
        "id": item_id,
        "kind": kind,
        "question": question,
        "expected_answer": answer,
        "rationale_en": en,
        "rationale_zh": zh,
        "segments": segments,
        "evidence": [{"segment": s, "excerpt": e} for s, e in evidence],
    }


def W(title, prompt, requirements, word_min, word_max):
    """One writing task (no model call; feedback stays opt-in)."""
    return {"title": title, "prompt": prompt, "requirements": requirements, "word_min": word_min, "word_max": word_max}


def day(n, level, theme_en, theme_zh, reading, listening, writing):
    r = {"title": reading["title"], "paragraphs": reading["paragraphs"], "items": reading["items"]}
    if reading.get("no_inference"):
        r["no_inference_reason"] = reading["no_inference"]
    return {
        "day": n,
        "level": level,
        "theme_en": theme_en,
        "theme_zh": theme_zh,
        "reading": r,
        "listening": {
            "title": listening["title"],
            "lines": [{"speaker": s, "text": t} for s, t in listening["lines"]],
            "items": listening["items"],
        },
        "writing": writing,
    }
