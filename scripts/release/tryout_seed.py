#!/usr/bin/env python3
"""Put synthetic samples into a throwaway FLH instance, through its HTTP API only.

    python3 -I -B scripts/release/tryout_seed.py http://127.0.0.1:PORT

tryout.py calls this after starting its server. It talks to 127.0.0.1 and nothing else (no proxy, no
redirect) and writes only into a server that holds nothing: no entry, Concept, listening material,
reading lesson, writing task, exam session, notebook item or speaking record. No route that could ask a provider is
called. All French and Chinese text below was written for this script.

Samples: scripts/demo/review_today/seed.py (listening script ls-wb1-u05 with two saved mistakes, one
marked for retry, and a typed Speaking take), Chinese-French questions saved as learning records,
the authored listening script ls-wb1-u01, one short reading passage and one writing task.
Exit 0 on success, 1 on any error, 2 when refused.
"""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REVIEW_SEED = os.path.join(HERE, "..", "demo", "review_today", "seed.py")

# route -> the list in its answer that must be empty.
EMPTY_LISTS = (("/entries", "entries"), ("/concepts", "concepts"), ("/listening/materials", "materials"),
               ("/reading/lessons", "lessons"), ("/writing/tasks", "tasks"),
               ("/exam/sessions", "sessions"))
EMPTY_HISTORY = ("notebook_items", "speaking_exercises", "speaking_takes")

# (input, context, category, explanation) — the explanation is stored as an imported analysis; None
# leaves the record without one.
QUESTIONS = (
    ("depuis 和 pendant 有什么区别？J’habite ici depuis trois ans，能换成 pendant 吗？",
     "在写一封自我介绍的邮件，想说我已经在这里住了三年。", "grammar",
     "depuis introduit une situation commencée dans le passé et qui dure encore ; pendant mesure une durée "
     "sans ce lien avec le présent. « J’habite ici depuis trois ans » : j’y habite toujours."),
    ("应该说 parler japonais 还是 parler le japonais？",
     "课上练习自我介绍时不确定要不要冠词。", "grammar",
     "Après parler, le nom d’une langue s’emploie le plus souvent sans article : « Je parle japonais. » "
     "« Je parle le japonais » existe aussi."),
    ("“我想预约一下”用法语怎么说才礼貌？Je veux un rendez-vous 可以吗？",
     "要给诊所打电话。", "pragmatics",
     "« Je voudrais prendre rendez-vous, s’il vous plaît » est plus poli que « Je veux un rendez-vous » : "
     "le conditionnel atténue la demande."),
    ("savoir 和 connaître 什么时候用哪个？Je sais Paris 对不对？",
     "和语伴聊旅行的时候卡住了。", None, None),
)

READING = {
    "title": "Le marché du samedi (texte d’essai)",
    "text": ("Le samedi matin, la place devant la mairie change complètement. Dès sept heures, les marchands "
             "installent leurs tables et les premières voitures cherchent une place dans les rues voisines.\n\n"
             "Nadia vient toujours avant neuf heures. Elle achète des légumes chez la même productrice depuis "
             "deux ans, puis elle s’arrête devant le stand de fromages pour demander un conseil.\n\n"
             "À midi, tout disparaît presque aussi vite que c’est arrivé. Il ne reste que quelques cagettes "
             "vides et l’odeur du pain."),
}

WRITING = {
    "title": "Un mot à un voisin (tâche d’essai)",
    "prompt": "Vous partez une semaine. Écrivez un court message à votre voisin pour lui demander d’arroser vos plantes.",
    "requirements": ["Dire quand vous partez et quand vous rentrez", "Expliquer ce qu’il faut faire", "Remercier"],
    "word_min": 40,
    "word_max": 90,
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def opener():
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())


# Runs review_today/seed.py unchanged, but its urlopen goes through an opener with no proxy and no redirect.
RUN_REVIEW_SEED = """import runpy, sys, urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

urllib.request.install_opener(urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect()))
sys.argv = sys.argv[1:]
runpy.run_path(sys.argv[0], run_name="__main__")
"""


class Refused(Exception):
    pass


def loopback_base(url):
    """The base URL when it is exactly http://127.0.0.1:PORT, else None."""
    u = urllib.parse.urlsplit(url)
    try:
        port = u.port
    except ValueError:
        return None
    if u.scheme != "http" or not port or u.netloc != f"127.0.0.1:{port}" or u.path not in ("", "/") or u.query or u.fragment:
        return None
    return f"http://127.0.0.1:{port}"


def call(base, method, path, statuses, body=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(base + path, data=data, method=method, headers={"Content-Type": "application/json"})
    try:
        with opener().open(req, timeout=15) as resp:
            status, raw = resp.status, resp.read()
    except urllib.error.HTTPError as e:
        with e:
            status, raw = e.code, e.read()
    if status not in statuses:
        raise SystemExit(f"{method} {path}: {status} {raw[:500].decode(errors='replace')}")
    return json.loads(raw or b"null")


def require_empty(base):
    for path, key in EMPTY_LISTS:
        rows = call(base, "GET", path, (200,)).get(key)
        if rows != []:
            raise Refused(f"this server is not empty (GET {path}); samples only go into a new database")
    today = call(base, "GET", "/review-today", (200,))
    history = today.get("history") or {}
    if today.get("items") != [] or any(history.get(k) != 0 for k in EMPTY_HISTORY):
        raise Refused("this server is not empty (GET /review-today); samples only go into a new database")


def review_today_samples(base):
    env = {k: v for k, v in os.environ.items() if not k.lower().endswith("_proxy")}
    env["no_proxy"] = env["NO_PROXY"] = "*"
    done = subprocess.run([sys.executable, "-I", "-B", "-c", RUN_REVIEW_SEED, REVIEW_SEED, base], env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=120)
    if done.returncode != 0:
        raise SystemExit(f"review_today/seed.py exited {done.returncode}: {(done.stderr or done.stdout).strip()[-800:]}")


def seed(base):
    require_empty(base)
    review_today_samples(base)
    for n, (question, context, category, explanation) in enumerate(QUESTIONS, 1):
        doc = {"schema_version": "learning_capture_v1", "capture_id": f"tryout-question-{n}", "source": "manual",
               "original_input": question, "original_context": context}
        if explanation:
            doc["analysis"] = {"category": category, "explanation": explanation, "confidence": 0.5,
                               "uncertainty": "Sample written for the try-out instance; no model produced it."}
        call(base, "POST", "/captures", (201,), doc)
    lesson = call(base, "POST", "/listening/scripts/ls-wb1-u01", (201,))
    if not (lesson.get("transcript") or {}).get("segments"):
        raise SystemExit("listening script ls-wb1-u01 was imported without transcript lines")
    call(base, "POST", "/reading/lessons", (201,), READING)
    call(base, "POST", "/writing/tasks", (201,), WRITING)


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    base = loopback_base(argv[0]) if len(argv) == 1 else None
    if base is None:
        print("refused: the only accepted argument is http://127.0.0.1:PORT of a throwaway server", file=sys.stderr)
        return 2
    try:
        seed(base)
    except Refused as e:
        print(f"refused: {e}", file=sys.stderr)
        return 2
    except SystemExit as e:
        print(f"seed failed: {e}", file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, AttributeError, subprocess.SubprocessError) as e:
        print(f"seed failed: {type(e).__name__}: {e}", file=sys.stderr)
        return 1
    print(f"samples saved: {len(QUESTIONS)} questions, 2 listening scripts, 2 notebook mistakes (1 to retry), "
          "1 Speaking take, 1 reading passage, 1 writing task")
    return 0


if __name__ == "__main__":
    sys.exit(main())
