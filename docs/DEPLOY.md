# Deploying

The repo ships a [Render Blueprint](../render.yaml). It creates Postgres 17, the API (with the
ingestion worker running in-process, `RUN_WORKER=true`) and the web app. Uploaded files go to any
S3-compatible bucket (Cloudflare R2, AWS S3, MinIO). Any host that runs Docker images works the
same way: both images are built from the repo root.

## Steps (Render)

1. **Bucket.** Create a private bucket (e.g. R2) and an access key limited to that bucket.
2. **Blueprint.** In Render: New → Blueprint, and pick this repository. Fill in the values marked
   `sync: false`:
   - `OPENAI_API_KEY`
   - `WEB_ORIGIN`: the docchat-web URL, e.g. `https://docchat-web.onrender.com`
   - `S3_BUCKET`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`
   - `DATABASE_URL`: fill in after step 3; leave it blank for now.
3. **Least-privilege database role** (one time). The API must not connect as the database owner,
   because the owner bypasses row-level security; it refuses to start in production if it does.
   With the External Database URL from the Render dashboard:

   ```bash
   psql "<external database url>" -v app_password='<a strong password>' -f docker/postgres/create-app-role.sql
   ```

   Then set `DATABASE_URL` to the internal URL with the user and password swapped:
   `postgres://docchat_app:<password>@<internal host>/docchat`. Redeploy the API; it runs the
   migrations on boot.

4. **Check.** `https://<api>/readyz` returns `{"ok":true}`. Sign up on the web URL,
   upload a PDF and ask a question.

## Cost and abuse limits for a public demo

These are set in the blueprint and can be changed in the dashboard:

| Setting                      | Demo value | Effect                                              |
| ---------------------------- | ---------- | --------------------------------------------------- |
| `DAILY_SPEND_LIMIT_USD`      | 3          | All AI calls stop for the day once this is reached  |
| `QUESTIONS_PER_USER_PER_DAY` | 60         | Per-account question quota (rolling 24 hours)       |
| `PAGES_PER_USER`             | 3000       | Total pages an account can store (default from env) |

## Scaling out

Set `RUN_WORKER=false` on the API and add a second service from the same image with the command
`node dist/worker.js` and the same environment. Every worker must read the **same storage**
(the S3 bucket). A worker that can't see uploaded files fails its jobs after retries. That is why
production uses S3 rather than a local disk.
