"""检查或新增主仓库 main 防删除、防非快进规则。不会替换已有规则或修改可见性。"""
import argparse
import json
import subprocess

from release import API, github_token

NAME = "Protect main from deletion and force pushes"
RULESET = {
    "name": NAME,
    "target": "branch",
    "enforcement": "active",
    "bypass_actors": [],
    "conditions": {"ref_name": {"include": ["refs/heads/main"], "exclude": []}},
    "rules": [{"type": "deletion"}, {"type": "non_fast_forward"}],
}


def api(path, body=None):
    args = ["curl", "-q", "-sS", "--http1.1", "--connect-timeout", "8",
            "--max-time", "30", "-H", "@-", "-w", "\n%{http_code}"]
    if body:
        args += ["-H", "Content-Type: application/json", "--data", json.dumps(body)]
    headers = f"Authorization: Bearer {github_token()}\nAccept: application/vnd.github+json\n"
    raw, code = subprocess.check_output(args + [API + path], input=headers.encode()).rsplit(b"\n", 1)
    if code not in (b"200", b"201"):
        raise SystemExit(f"GitHub {code.decode()}，请检查仓库套餐和管理权限。")
    return json.loads(raw)


def protect(apply=False):
    repo = api("")
    if repo["id"] != 1511118152 or repo["default_branch"] != "main":
        raise SystemExit("仓库或默认分支与预期不符")
    rules = api("/rulesets?per_page=100")
    found = next((r for r in rules if r["name"] == NAME), None)
    if not found:
        if not apply or len(rules) >= 100:
            raise SystemExit("未找到目标规则集或需检查更多分页，未写入。")
        found = api("/rulesets", RULESET)
    rule = api(f"/rulesets/{int(found['id'])}")
    if (any(rule.get(k) != RULESET[k] for k in ("target", "enforcement", "conditions", "bypass_actors"))
            or not {"deletion", "non_fast_forward"} <= {r["type"] for r in rule["rules"]}):
        raise SystemExit("规则集与预期不符，请人工复核，未覆盖已有配置。")
    print("已核实 main 禁止删除及非快进推送。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="没有同名规则集时创建")
    protect(parser.parse_args().apply)
