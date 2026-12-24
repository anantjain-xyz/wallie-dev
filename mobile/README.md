# Wallie for iOS

A [Capacitor](https://capacitorjs.com) app that loads the hosted Wallie web app
in a full-screen web view. It has no app code of its own: a web deploy updates
what the app shows, and a new App Store build is needed only when something in
this directory changes.

This directory is a standalone package. It is not part of the root pnpm
install, and the root lint, typecheck and format checks skip it.

## What is here

| Path                           | Purpose                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------- |
| `capacitor.config.json`        | Bundle ID, the URL the app loads, and web view settings                       |
| `www/`                         | Files bundled into the app: placeholders Capacitor needs and the offline page |
| `ios/App/`                     | The Xcode project (`App.xcodeproj`), app icon, launch screen, Info.plist      |
| `ios/App/CapApp-SPM/`          | Swift package that links Capacitor; rewritten by `pnpm sync`, do not edit     |
| `../.github/workflows/ios.yml` | Simulator checks on pull requests and automatic TestFlight delivery on main   |

## How the shell behaves

- It opens `https://www.wallie.dev/login`, which sends a signed-in user to
  their workspace. Capacitor quits at launch unless a bundled file matches
  `server.appStartPath`, which is why `www/login` exists; keep the two in
  step.
- Links to `wallie.dev` and `www.wallie.dev` stay in the app. Every other link
  (GitHub, Linear, docs on other hosts) opens in Safari.
- A Wallie link that asks for a new tab, such as a session attachment, opens
  in a sheet with a Done button (`SameSiteWindowPlugin`). The sheet shares the
  app's sign-in.
- A file the web app downloads, such as an analytics export or an artifact,
  opens the share sheet (Save to Files, AirDrop, Mail). The web app saves a
  file by clicking a link to data it holds in memory; `FileDownloadPlugin`
  puts a script in the page that catches that click and passes the file to
  the app. A download started inside that sheet is not handled.
- If the site cannot be loaded, the app shows `www/offline.html`.
- The web view fills the safe area and nothing else, so the page never runs
  under the status bar, the home indicator or the screen's rounded corners.
  `WallieShellViewController` pins it there and paints the strips outside it
  to match the page: the top of the colour field above, the canvas colour
  elsewhere. The simulator launch check in CI fails if
  the web view and the safe area differ.
- The launch image stays up until the first page has loaded, or for 10
  seconds if the load is slow.
- Swiping from the left edge goes back a page.
- The user agent ends in `WallieIOS`, so the web app can tell it is running in
  the shell.

Known limits:

- **Connect integrations on the web.** A flow that leaves for another site and
  comes back, such as installing the GitHub App, opens in Safari, which has a
  different sign-in from the app.
- **Sign in with the 6-digit code.** The sign-in email also has a link, which
  opens Safari, not the app.
- **The strips follow the phone's appearance, not the Wallie theme.** With
  Wallie set to dark on a phone in light mode, or the reverse, the status bar
  and home indicator strips do not match the page.
- **No push notifications yet.**

## Run it locally

You need a Mac with Xcode 27 or later and Node 24 or later.

```bash
cd mobile
pnpm install
pnpm sync
pnpm open
```

`pnpm sync` copies `www/` and `capacitor.config.json` into the Xcode project;
run it again after changing either. `pnpm open` opens the project in Xcode,
where you pick a simulator and press Run.

To load a local dev server instead of production, change `server.url` in
`capacitor.config.json` to its address, add `"cleartext": true` next to it for
plain `http`, and run `pnpm sync`. Do not commit that change.

## Ship a build to TestFlight

### One-time setup

1. Join the [Apple Developer Program](https://developer.apple.com/programs/enroll/).
2. In [Certificates, Identifiers & Profiles](https://developer.apple.com/account/resources/identifiers/list),
   register an App ID with the bundle ID `dev.wallie.app`. To use a different
   bundle ID, change `appId` in `capacitor.config.json` and
   `PRODUCT_BUNDLE_IDENTIFIER` (twice) in `ios/App/App.xcodeproj/project.pbxproj`
   first. It cannot change after the first upload.
3. In [App Store Connect](https://appstoreconnect.apple.com/apps), create a
   new iOS app with that bundle ID.
4. In App Store Connect → Users and Access → Integrations → App Store Connect
   API, create a team key with the **Admin** role and download its `.p8` file.
   Apple's cloud signing, which the workflow relies on, needs that role.
5. In the repository's Settings → Environments, create an environment named
   `testflight` and limit its deployment branches to `main`. The upload job
   runs in that environment, so only a run from `main` can read the secrets.
6. Add four secrets to the `testflight` environment:

   | Secret          | Value                                                                 |
   | --------------- | --------------------------------------------------------------------- |
   | `APPLE_TEAM_ID` | The 10-character Team ID from the developer account's Membership page |
   | `ASC_KEY_ID`    | The key's Key ID                                                      |
   | `ASC_ISSUER_ID` | The Issuer ID shown above the key list                                |
   | `ASC_KEY_P8`    | The full contents of the `.p8` file                                   |

7. In TestFlight, invite testers to **Wallie Internal**. The workflow assigns
   builds to this internal group. If you recreate the app or group, update
   the corresponding App Store Connect IDs in `testflight.mjs`.

### Each release

A push to `main` that changes `mobile/**` (except Markdown) or
`.github/workflows/ios.yml` starts a release. Pull requests only run checks.
For a manual release, choose **Actions → iOS → Run workflow** on `main`.

After the simulator checks pass, the workflow archives the app and uses
Apple's cloud signing to upload it. Each new run uses its run number as the
build number. The version comes from `MARKETING_VERSION` in `project.pbxproj`.

After upload, the separate `distribute` job waits up to 30 minutes for Apple
to process the build and confirm that **Wallie Internal** can test it.
If distribution times out, choose **Re-run failed jobs** to retry the existing
build. **Re-run all jobs** would upload the same build number again, which
Apple rejects. Start a new workflow run if you need a new upload.

## Update Capacitor

Change the three `@capacitor/*` versions in `package.json` together, run
`pnpm install` and `pnpm sync`, and commit the result. Check the Capacitor
upgrade guide for the Xcode version the new release needs and update the
runner in `.github/workflows/ios.yml` to match.
