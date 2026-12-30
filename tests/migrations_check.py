"""Every table a migration creates must be granted to the server role (this project doesn't auto-grant).
Without the grant, the live server can't read or write it and the feature fails silently."""
import glob, re, sys
sql = "\n".join(open(f).read() for f in sorted(glob.glob("supabase/migrations/*.sql")))
tables = re.findall(r"create table if not exists (?:public\.)?(\w+)", sql, re.I) + re.findall(r"create table (?!if)(?:public\.)?(\w+)", sql, re.I)
missing = [t for t in sorted(set(tables)) if not re.search(rf"grant [^;]*on [^;]*\b(?:public\.)?{t}\b[^;]* to service_role", sql, re.I)]
if missing:
    sys.exit("No 'grant ... to service_role' for: " + ", ".join(missing))
print("all", len(set(tables)), "tables granted to service_role")
