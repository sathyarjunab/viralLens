# Deploying

The repo ships a [Render Blueprint](../render.yaml) that runs on Render's **free plan**. It
creates three things:

- **Postgres 17 with pgvector.** It holds everything: accounts, documents, the original files
  (`STORAGE_DRIVER=postgres`), search vectors, chats and the job queue.
- **The API**, with the ingestion worker running in the same process (`RUN_WORKER=true`).
- **The web app.**

No S3 bucket is needed. Each file is stored in the `stored_files` table under the same row-level
security as other content. Deleting a version, a document or an account removes the file **in the
same transaction** as its text and vectors.

## Steps

1. **Render account.** Sign up at render.com with GitHub and give it access to this repository.
2. **Blueprint.** New → Blueprint, pick the repo, and fill in the values marked `sync: false`:
   - `OPENAI_API_KEY`
   - `WEB_ORIGIN`: the web service's URL, e.g. `https://docchat-web.onrender.com`
   - `API_INTERNAL_URL` (on docchat-web): the API's public URL, e.g. `https://docchat-api.onrender.com`
   - `DATABASE_URL`: leave it empty for now. The API won't start until step 3 is done.
3. **Least-privilege database role** (one time). The API must not connect as the database owner,
   because the owner bypasses row-level security; the API refuses to start in production if it
   does. Copy the **External Database URL** from the database's page and run:

   ```bash
   psql "<external database url>" -v app_password='<a strong password>' -f docker/postgres/create-app-role.sql
   ```

   (No local psql? Use the database's **Shell** tab in Render, or `docker run --rm -i postgres:17 psql …`.)

   Then set `DATABASE_URL` on the API to the **Internal Database URL**, with the user and password
   replaced: `postgres://docchat_app:<password>@<internal host>/docchat`. Redeploy the API. It
   runs the migrations on boot.

4. **Check.** `https://<api>/readyz` returns `{"ok":true}`. Then sign up on the web URL, upload a
   PDF and ask a question.

## What the free plan means

| Limit                                        | Effect on reviewers                                            |
| -------------------------------------------- | -------------------------------------------------------------- |
| Services sleep after 15 idle minutes         | The first visit takes about a minute while web and API wake up |
| 512 MB memory per service                    | Very large PDFs (hundreds of table-heavy pages) may fail       |
| Free database: 1 GB, no backups, **30 days** | Enough for a review; upgrade or recreate it afterwards         |

## Cost and abuse limits

These are set in the blueprint and can be changed in the dashboard:

| Setting                      | Value | Effect                                             |
| ---------------------------- | ----- | -------------------------------------------------- |
| `DAILY_SPEND_LIMIT_USD`      | 2     | All AI calls stop for the day once this is reached |
| `QUESTIONS_PER_USER_PER_DAY` | 60    | Per-account question quota (rolling 24 hours)      |
| `PAGES_PER_USER`             | 1500  | Total pages an account can store                   |

Also set a monthly budget in the OpenAI dashboard (Limits) as a second safeguard.

## Upgrading

- **No sleep, more memory:** set the API's `plan` to `starter`.
- **Private networking:** with both services on paid plans, set `API_INTERNAL_URL` from the API
  service's `hostport` (private network) and `TRUST_PROXY=1`.
- **More workers:** set `RUN_WORKER=false` on the API and add a worker service from the same image
  with the command `node dist/worker.js`.
- **Large files:** once files outgrow the database, switch to `STORAGE_DRIVER=s3` (AWS S3,
  Cloudflare R2, MinIO) with the `S3_*` variables in `.env.example`.
