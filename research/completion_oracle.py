"""Records where Todoist moves repeating tasks when they are completed. Clone Lab only; deletes what it adds.
Usage: python research/completion_oracle.py <output.json>"""
import datetime, json, re, sys, urllib.parse, urllib.request, uuid
TOKEN = next(re.match(r"\s*TODOIST_API_KEY\s*=\s*(.*)", l)[1].strip().strip("\"'") for l in open(".env", encoding="utf-8-sig") if "TODOIST_API_KEY" in l)
def sync(**d):
    b = urllib.parse.urlencode({k: v if isinstance(v, str) else json.dumps(v) for k, v in d.items()}).encode()
    return json.load(urllib.request.urlopen(urllib.request.Request("https://api.todoist.com/api/v1/sync", data=b, headers={"Authorization": "Bearer " + TOKEN}), timeout=30))
def cmd(t, a, temp=None): return {"type": t, "uuid": str(uuid.uuid4()), "args": a, **({"temp_id": temp} if temp else {})}
lab = [p["id"] for p in sync(sync_token="*", resource_types=["projects"])["projects"] if p["name"] == "Clone Lab"]
assert len(lab) == 1
CASES = [("every 3 days", "2026-12-20"), ("every! 3 days", "2026-12-20"), ("every monday", "2026-12-14"), ("every day", "2026-12-20"),
         ("every month", "2026-10-31"), ("every day", "2026-12-28"), ("every other friday", "2026-12-11"), ("every day at 9am", "2026-12-20T09:00:00")]
temps = [str(uuid.uuid4()) for _ in CASES]
r = sync(commands=[cmd("item_add", {"content": "oracle", "project_id": lab[0], "auto_reminder": False, "due": {"date": d, "string": s, "lang": "en", "is_recurring": True}}, t) for (s, d), t in zip(CASES, temps)])
ids = [r["temp_id_mapping"].get(t) for t in temps]
out = []
try:
    get = lambda: {i["id"]: i.get("due") for i in sync(sync_token="*", resource_types=["items"])["items"]}
    before = get(); c = sync(commands=[cmd("item_close", {"id": i}) for i in ids if i]); after = get()
    for (s, d), i in zip(CASES, ids):
        out.append({"string": s, "set": d, "before": (before.get(i) or {}).get("date"), "after": (after.get(i) or {}).get("date")}); print(out[-1])
finally:
    print("deleted", list(sync(commands=[cmd("item_delete", {"id": i}) for i in ids if i])["sync_status"].values()))
json.dump({"now": datetime.datetime.now().isoformat(timespec="minutes"), "results": out}, open(sys.argv[1], "w"), indent=1)
