"""Build internal/starter/pack/starter_course_v1.json from the authoring modules.

Run from the repository root:

    python3 -B content/starter/authoring/build.py           # write the pack
    python3 -B content/starter/authoring/build.py --check   # exit 1 when stale

The Go package internal/starter validates the result (go test ./internal/starter).
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.dont_write_bytecode = True
sys.path.insert(0, HERE)

import days_a  # noqa: E402
import days_b  # noqa: E402

OUT = os.path.normpath(os.path.join(HERE, "..", "..", "..", "internal", "starter", "pack", "starter_course_v1.json"))

PACK = {
    "schema_version": "flh_starter_course_v1",
    "source": {
        "kind": "machine_authored",
        "notice_en": "Machine-written practice material for this app. It is not official exam material and no teacher has reviewed it. People, businesses and notices are fictional.",
        "notice_zh": "本应用的机器编写练习材料，不是官方考试材料，也没有经过教师审核。人物、商家和通知均为虚构。",
    },
    "days": days_a.DAYS + days_b.DAYS,
}


def render():
    return json.dumps(PACK, ensure_ascii=False, indent=1) + "\n"


def main():
    text = render()
    if "--check" in sys.argv:
        try:
            with open(OUT, encoding="utf-8") as f:
                current = f.read()
        except FileNotFoundError:
            current = None
        if current != text:
            print("starter_course_v1.json is stale: run build.py", file=sys.stderr)
            return 1
        print("starter_course_v1.json is up to date")
        return 0
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        f.write(text)
    print("wrote internal/starter/pack/starter_course_v1.json:", len(PACK["days"]), "days")
    return 0


if __name__ == "__main__":
    sys.exit(main())
