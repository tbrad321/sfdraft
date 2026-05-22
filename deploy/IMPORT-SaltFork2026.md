# Import SaltFork2026 into Production

Run this from your Render service shell:

```bash
sqlite3 /app/data/draft.sqlite < /opt/render/project/src/deploy/export-SaltFork2026.sql
```

Verify import:

```bash
sqlite3 /app/data/draft.sqlite "select code, json_extract(state_json,'$.status') as status, json_array_length(json_extract(state_json,'$.players')) as players, json_array_length(json_extract(state_json,'$.picks')) as picks from drafts where code='SaltFork2026';"
```

You should see one row for `SaltFork2026`.
