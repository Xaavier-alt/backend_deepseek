# Xylex Gaming website

Node 20+ server with server-rendered pages, a small JSON API and a green/black responsive front end.
Only one optional dependency (`mongodb`), so installs are fast and there is little to keep patched.

## Run it
```
cp .env.example .env     # fill in SESSION_SECRET at minimum
npm install              # installs the optional mongodb driver
npm start                # http://localhost:5000
npm test                 # end-to-end smoke test (74 checks)
```

## Deploy on Render
1. Push this folder to GitHub (the `.env` file is ignored, keep it that way).
2. Create a Web Service from the repo (or use `render.yaml`). Build `npm install`, start `npm start`.
3. Set the variables from `.env.example` in Render's Environment tab. **Set `MONGODB_URI`**: without it, applications and accounts are saved to disk, which Render erases on deploy.
4. In Google Cloud and the Discord developer portal, register the two callback URLs listed in `.env.example`.

## Editing content
Games, technology, news, jobs, team and FAQ live in `data/*.json`. Edit and redeploy (or restart); no code changes needed.
Images are served from `public/images/`. Put your existing image files there with the same names as before.

## Where things are
- `src/app.js` routes (pages, API, auth, admin) - `src/security.js` sessions, CSRF, hashing, rate limits
- `views/` page templates - `public/css/styles.css`, `public/js/app.js` front end
- Admin: sign in with Google or Discord using an email in `ADMIN_EMAILS`, then open `/admin`.
