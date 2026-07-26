# Deploying Reeltape to GitHub Pages

This project ships with `.github/workflows/deploy.yml`, which builds and
publishes the app to GitHub Pages automatically on every push to `main`.
No manual build/upload step is needed.

## One-time setup

1. Create a new GitHub repository (public or private — GitHub Pages works
   for both on paid plans; public repos get it free).
2. Push this project to it:
   ```
   git init
   git add .
   git commit -m "Reeltape phase 11"
   git branch -M main
   git remote add origin https://github.com/<your-username>/<your-repo>.git
   git push -u origin main
   ```
3. In the repo on GitHub: **Settings → Pages → Build and deployment →
   Source**, choose **"GitHub Actions"** (not "Deploy from a branch").
4. Push (or re-run the workflow from the **Actions** tab) — the site will
   be live at `https://<your-username>.github.io/<your-repo>/` a minute
   or two later.

That's it for every future update too: just `git push`, and the Action
rebuilds and redeploys automatically.
