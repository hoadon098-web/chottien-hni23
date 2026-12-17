#!/usr/bin/env python3
"""Compile src/firebase.rules.src.json ($defs macros + rules) into deterministic Firebase RTDB rules JSON."""

import argparse
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SRC = os.path.join(ROOT, "src", "firebase.rules.src.json")
DEFAULT_OUT = os.path.join(ROOT, "src", "firebase.rules.json")
DEFAULT_ROOT_OUT = os.path.join(ROOT, "firebase.rules.json")

_DEF_KEY_RE = re.compile(r"^([A-Za-z_][A-Za-z0-9_]*)(?:\(([^()]*)\))?$", re.ASCII)
_PARAM_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$", re.ASCII)
_CALL_RE = re.compile(r"\{\{([A-Za-z_][A-Za-z0-9_]*)(?:\(([^()]*)\))?\}\}", re.ASCII)


def parse_macro_defs(raw_defs):
    if raw_defs is None:
        return {}
    if not isinstance(raw_defs, dict):
        raise ValueError("'$defs' phai la JSON object")
    defs = {}
    for k, v in raw_defs.items():
        if not isinstance(k, str) or not isinstance(v, str):
            raise ValueError(f"Macro '{k}' trong '$defs' phai co key va value dang chuoi")
        m = _DEF_KEY_RE.match(k.strip())
        if not m:
            raise ValueError(f"Ten macro khong hop le trong '$defs': {k!r}")
        name = m.group(1)
        params_raw = m.group(2)
        params = []
        if params_raw is not None:
            parts = [p.strip() for p in params_raw.split(",")]
            if not parts or any(not _PARAM_RE.match(p) for p in parts):
                raise ValueError(f"Danh sach tham so macro khong hop le: {k!r}")
            if len(set(parts)) != len(parts):
                raise ValueError(f"Trung ten tham so trong macro: {k!r}")
            params = parts
        if name in defs:
            raise ValueError(f"Trung ten macro trong '$defs': {name!r}")
        defs[name] = (params, v)
    return defs


def _expand_str(text, defs, locals_map=None, stack=()):
    locals_map = locals_map or {}

    def repl(match):
        name = match.group(1)
        args_raw = match.group(2)
        if args_raw is None and name in locals_map:
            return locals_map[name]
        if name not in defs:
            raise ValueError(f"Macro khong ton tai: {{{{{name}}}}}")
        if name in stack:
            cycle = " -> ".join([*stack, name])
            raise ValueError(f"Phat hien vong lap macro: {cycle}")
        params, template = defs[name]
        if args_raw is None:
            if params:
                raise ValueError(f"Macro '{name}' can {len(params)} tham so, nhung duoc goi khong tham so")
            next_locals = {}
        else:
            args = [a.strip() for a in args_raw.split(",")] if args_raw.strip() else []
            if len(args) != len(params):
                raise ValueError(f"Macro '{name}' can {len(params)} tham so, nhan duoc {len(args)}")
            expanded_args = [_expand_str(a, defs, locals_map, (*stack, name)) for a in args]
            next_locals = dict(zip(params, expanded_args))
        return _expand_str(template, defs, next_locals, (*stack, name))

    out = text
    # Expand iteratively only if a replacement introduced nothing new? _expand_str recurses directly,
    # then check for any malformed/unmatched braces remaining.
    out = _CALL_RE.sub(repl, out)
    if "{{" in out or "}}" in out:
        raise ValueError(f"Con cu phap '{{{{...}}}}' chua duoc mo rong trong bieu thuc: {out!r}")
    return out


def _expand_node(node, defs):
    if isinstance(node, str):
        return _expand_str(node, defs)
    if isinstance(node, dict):
        return {k: _expand_node(v, defs) for k, v in node.items()}
    if isinstance(node, list):
        return [_expand_node(x, defs) for x in node]
    return node


def render_rules_text(src_obj):
    if not isinstance(src_obj, dict) or "rules" not in src_obj or not isinstance(src_obj["rules"], dict):
        raise ValueError("File nguon rules phai la JSON object co truong 'rules' dang object")
    defs = parse_macro_defs(src_obj.get("$defs"))
    # Validate all macros eagerly so unused macros with cycles or unknown refs are also caught
    for name, (params, tpl) in defs.items():
        dummy_locals = {p: "0" for p in params}
        _expand_str(tpl, defs, dummy_locals, (name,))
    expanded = _expand_node(src_obj["rules"], defs)
    return json.dumps({"rules": expanded}, ensure_ascii=False, indent=2) + "\n"


def compile_rules_file(src_path=DEFAULT_SRC):
    with open(src_path, "r", encoding="utf-8") as f:
        src_obj = json.load(f)
    return render_rules_text(src_obj)


def _read_if_exists(path):
    if not os.path.isfile(path):
        return None
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def sync_firebase_rules(src_path=DEFAULT_SRC, out_path=DEFAULT_OUT, root_out_path=DEFAULT_ROOT_OUT, check=False, sync_root=True):
    expected = compile_rules_file(src_path)
    targets = [out_path]
    if sync_root and root_out_path and os.path.abspath(root_out_path) != os.path.abspath(out_path):
        targets.append(root_out_path)

    if check:
        mismatches = []
        for t in targets:
            actual = _read_if_exists(t)
            if actual != expected:
                mismatches.append(t)
        return mismatches, expected

    changed = []
    for t in targets:
        actual = _read_if_exists(t)
        if actual != expected:
            os.makedirs(os.path.dirname(os.path.abspath(t)), exist_ok=True)
            with open(t, "w", encoding="utf-8", newline="\n") as f:
                f.write(expected)
            changed.append(t)
    return changed, expected


def main(argv=None):
    parser = argparse.ArgumentParser(description="Sinh firebase.rules.json tu src/firebase.rules.src.json")
    parser.add_argument("--src", default=DEFAULT_SRC, help="Duong dan file nguon rules co $defs")
    parser.add_argument("--out", default=DEFAULT_OUT, help="Duong dan file rules dich (mac dinh: src/firebase.rules.json)")
    parser.add_argument("--root-out", default=DEFAULT_ROOT_OUT, help="Duong dan ban sao o thu muc goc (mac dinh: firebase.rules.json)")
    parser.add_argument("--no-root-rules", action="store_true", help="Khong dong bo firebase.rules.json o thu muc goc")
    parser.add_argument("--check", action="store_true", help="Chi kiem tra dong bo, tra ma loi != 0 neu lech")
    args = parser.parse_args(argv)

    try:
        items, _ = sync_firebase_rules(
            src_path=args.src,
            out_path=args.out,
            root_out_path=args.root_out,
            check=args.check,
            sync_root=not args.no_root_rules,
        )
    except Exception as exc:
        print(f"Loi sinh Firebase Rules: {exc}", file=sys.stderr)
        return 1

    if args.check:
        if items:
            print(
                "Firebase Rules chua khop src/firebase.rules.src.json: "
                + ", ".join(items)
                + " — chay 'python3 scripts/gen_firebase_rules.py' va commit lai.",
                file=sys.stderr,
            )
            return 1
        print("Firebase Rules khop 100% src/firebase.rules.src.json")
        return 0

    if items:
        print("Da cap nhat Firebase Rules:", ", ".join(items))
    else:
        print("Firebase Rules da dong bo san.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
