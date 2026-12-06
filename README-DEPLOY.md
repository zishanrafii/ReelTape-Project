# Deploying ReelTape to GitHub Pages

The repository includes `.github/workflows/deploy.yml`. After the workflow is committed to the **existing ReelTape GitHub repository**, pushes to `main` run the regression suite, syntax checks, production build, and (for non-PR events) GitHub Pages deployment.

## One-time repository setup

1. Open the existing ReelTape repository on GitHub. Do not create a replacement repository.
2. Open **Settings → Pages → Build and deployment → Source** and select **GitHub Actions**.
3. Confirm that the default production branch is `main`, or update the workflow branch filters to match the repository's actual production branch.
4. Push the approved project changes to that repository.
5. Open **Actions** and confirm that the `Build and Deploy to GitHub Pages` workflow passes.

For a project repository, the workflow derives the Pages base path as `/<repository-name>/`; for a `<username>.github.io` repository it uses `/`. The built artifact is deployed only after tests and build succeed. Pull requests run checks and build but do not deploy.

## Release verification

Use `docs/RELEASE_CHECKLIST.md` before announcing a public release. A successful local unit-test run is not proof of browser/device compatibility, audio quality, or a successful hosted deployment. Confirm the live URL and test it after the GitHub Actions deployment completes.

## Existing repository only

Do not run `git init`, create a new remote, or replace the existing project repository as part of this release. Commit and push through the repository already associated with ReelTape.
