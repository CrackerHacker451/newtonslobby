# Newton's Lobby

The website at [newtonslobby.com](https://newtonslobby.com) is the browser companion for the [Newton's Lobby Android app](https://github.com/CrackerHacker451/UniLink_v2). Both are configured for Firebase project `uni-link-b7f2c`, Firebase Authentication, and the default Firestore database.

- **Accounts** use the same Firebase UID on both clients when you sign in with the same verified email/password or Google account. The updated Android sign-in accepts the full email used on the website. It also preserves the existing Newton username format. A legacy username without a verified inbox needs account recovery or provider linking before it can use the verified-email web flow.
- **Team Squads** uses `projects/{projectId}` directly on both clients. The two clients see the same teams and available spots and can create and join projects. Existing canonical documents stay in place. This change does not import historical mirror collections or browser-local demo data.
- **Published events** come from Firestore `campusEvents`. Trusted admins publish records with `published: true`, `title`, `organizer`, `description`, and the organizer's HTTPS `url`. Optional filters are `region` (`india` or `global`), `category` (`algo`, `ai`, `gov`, `cyber`, `web3`, or `space`), and `format` (`online` or `in-person`).
- **Web DareDrop** keeps uploaded videos private in Firebase Storage. Android's community proof feed stays separate. Browser study notes and media previews remain local.

## Connected campus companion

The home page reads the signed-in user's canonical Android profile from `users/{uid}` and the active club directory from `clubs`. These views are read-only and clear when the account changes. Team invitations use `https://newtonslobby.com/?team=ID#teams` and open the corresponding live project after sign-in. Explicit Android links open Teams, Clubs, or a specific project in a compatible app version; no credentials are included. Install the companion Android release before testing links. Browsers without the app can continue using the website. The companion also reads the user's own notification inbox (latest 30, with mark-as-read), recorded UniCoins balance, and participant-only conversation list (up to 30). Clicking a conversation opens Android; no browser access to message text or encryption keys is added. Club administration, browser message composition, calls, wallet transfers and AI history remain separate pending security work.

## Release

1. Review and deploy Firestore and Storage rules **from the Android repository**. It owns the combined rules for both clients, so website releases can deploy Hosting independently. See the companion PR and test both clients on a staging Firebase project.
2. Enable Email/Password and Google in Firebase Authentication for `uni-link-b7f2c`. Authorize `newtonslobby.com` and verify email verification, reset, and Google sign-in. Set the password policy to Require with a 12-character minimum for new credentials and enable email enumeration protection. Provision Firestore and the default Storage bucket for uploads.
3. Deploy this repository with `firebase deploy --only hosting --project uni-link-b7f2c`. Release the updated Android app using its existing signing and distribution process. Verify create and join from both clients with a verified test account.

The website reads Firebase Hosting configuration from `/__/firebase/init.json` and refuses a different production project. The separate `newtonslobby-3c54c` Firebase mirror is a different project. For browser tests, use a local Firebase Hosting emulator configuration with a `demo-` project ID.

## License

MIT License © 2026 Newton's Lobby Team & Contributors.
