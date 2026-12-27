"""Records how Todoist interprets date phrases, for use as test fixtures.

Only touches the project named "Clone Lab". Every task it adds is deleted at the end.
Usage: python research/date_oracle.py <output.json>
"""
import datetime, json, re, sys, urllib.error, urllib.parse, urllib.request, uuid

PHRASES = """today|tod|tomorrow|tom|tmr|yesterday|monday|fri|friday|sat|next friday|next monday|next week|next month|next year|this weekend|weekend|next weekend|later this week
in 3 days|in 1 day|in 2 weeks|in a week|in 3 months|in 2 hours|in 30 minutes|+3 days|5 days from now|end of month|eom|mid january|first day|last day
jan 5|5 jan|january 5th|5th january|jan 5 2028|dec 20|dec 24|dec 31|27th|3rd|15|1/5|1/5/2027|2027-02-03|feb 30|2/29|new year|new year day|valentine|halloween|christmas
3pm|15:00|at 8|8am|11:59pm|noon|midnight|tonight|this morning|this afternoon|this evening|tomorrow morning|tomorrow evening|tomorrow at 9|tomorrow 9:30am|fri 3pm|3pm fri|jan 5 at 14:30|today at 1am|monday 9
every day|daily|ev day|everyday|every morning|every evening|every night|every day at 9am|daily at 21:00|every weekday|every workday|every weekend|every week|weekly|every month|monthly|every year|yearly|every quarter|quarterly|every hour|every 2 hours
every monday|ev mon|every mon, wed, fri|every tue and thu at 6pm|every fri 3pm|every other day|every other week|every other friday|every 2 fridays|every 2nd friday|every 3 days|every 2 weeks|every 3 months|every 2 years|every 3rd day
every 15|every 15th|every 1st|every 31|every 30|every 2, 15, 27|every last day|every last friday|every 1st monday|every 3rd wednesday|every first workday|every last workday|every 1st wed jan, 3rd thu jul|every jan 5|every 14 jan, 14 apr|every dec 25|every feb 29
every! day|every! 3 days|every! week|every! monday|after 3 days|every 3 days starting jan 10|every day starting jan 3|every mon starting jan 11|every day until jan 5|every day ending jan 5|every day from jan 3 until jan 9|every day for 3 weeks|every monday at 9am starting jan 11
every 2nd friday starting jan 9|every other friday starting jan 2|every 31 starting feb 1|every 30 starting feb 1|every last day starting feb 1|every 3 months starting nov 30|every month starting jan 31|every feb 29 starting jan 1 2027|every workday starting jan 2|every! 2 weeks starting jan 4
someday|soon|asap|maybe|every|p1 today|may|march|sun|second|every blue moon|no date|0 days|in 0 days|32nd|25:00|13pm""".replace("\n", "|").split("|")
PHRASES = list(dict.fromkeys(p.strip() for p in PHRASES if p.strip()))

def token():
    for line in open(".env", encoding="utf-8-sig"):
        m = re.match(r"\s*TODOIST_API_KEY\s*=\s*(.*)", line)
        if m: return m[1].strip().strip("\"'")
    raise SystemExit("TODOIST_API_KEY not found")

TOKEN = token()

def sync(**data):
    body = urllib.parse.urlencode({k: json.dumps(v) if not isinstance(v, str) else v for k, v in data.items()}).encode()
    req = urllib.request.Request("https://api.todoist.com/api/v1/sync", data=body, headers={"Authorization": "Bearer " + TOKEN})
    try:
        return json.load(urllib.request.urlopen(req, timeout=60))
    except urllib.error.HTTPError as e:
        raise SystemExit(f"HTTP {e.code}: {e.read()[:300]}")

def cmd(type_, args, temp=None):
    c = {"type": type_, "uuid": str(uuid.uuid4()), "args": args}
    if temp: c["temp_id"] = temp
    return c

lab = [p for p in sync(sync_token="*", resource_types=["projects"])["projects"] if p["name"] == "Clone Lab"]
if len(lab) != 1: raise SystemExit("expected exactly one Clone Lab project")
lab = lab[0]["id"]
now = datetime.datetime.now()
ids, results, made = {}, [], []
try:
    for start in range(0, len(PHRASES), 50):
        cmds, by_uuid = [], {}
        for p in PHRASES[start:start + 50]:
            temp = str(uuid.uuid4())
            c = cmd("item_add", {"content": "oracle", "project_id": lab, "due": {"string": p, "lang": "en"}, "auto_reminder": False}, temp)
            cmds.append(c); by_uuid[c["uuid"]] = (p, temp)
        r = sync(commands=cmds)
        for u, (p, temp) in by_uuid.items():
            st = r["sync_status"].get(u)
            if st == "ok":
                ids[r["temp_id_mapping"][temp]] = p; made.append(r["temp_id_mapping"][temp])
            else:
                results.append({"phrase": p, "error": (st or {}).get("error_tag") or (st or {}).get("error")})
    for i in sync(sync_token="*", resource_types=["items"])["items"]:
        if i["id"] in ids:
            d = i.get("due")
            results.append({"phrase": ids[i["id"]], "due": d and {k: d.get(k) for k in ("date", "string", "is_recurring", "timezone")}})
finally:
    for s in range(0, len(made), 100):
        r = sync(commands=[cmd("item_delete", {"id": i}) for i in made[s:s + 100]])
        bad = [v for v in r["sync_status"].values() if v != "ok"]
        if bad: print("DELETE FAILURES", bad)
order = {p: n for n, p in enumerate(PHRASES)}
results.sort(key=lambda r: order[r["phrase"]])
json.dump({"now": now.isoformat(timespec="minutes"), "weekday": now.strftime("%A"), "week_start": "sunday", "results": results}, open(sys.argv[1], "w", encoding="utf-8"), indent=1)
print("now", now, "phrases", len(PHRASES), "recorded", len(results), "created+deleted", len(made))
for r in results:
    d = r.get("due")
    print(f'{r["phrase"]:42} ' + (f'{d["date"]:20} {"R" if d["is_recurring"] else " "} {d["string"]}' if d else f'-- {r.get("error", "no date")}'))
