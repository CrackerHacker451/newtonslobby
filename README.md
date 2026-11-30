# Newton's Lobby

Newton's Lobby is a campus website for finding project teams, checking published events, and submitting DareDrop videos. The active web app uses the Firebase project associated with its Hosting domain.

Production sites: [newtonslobby.com](https://newtonslobby.com), [Firebase site](https://newtonslobby-3c54c.web.app), and [Firebase mirror](https://uni-link-b7f2c.web.app).

## Web data

- Firebase Authentication handles email and password, email verification, password reset, and Google sign-in. A display name is stored on the Firebase account. An email verification confirms access to that inbox.
- Firestore stores teams created by verified accounts. Joining a team adds only the signed-in user's membership and respects team capacity. Team names, project descriptions, and the creator's display name are visible to other verified members.
- The public event directory reads published Firestore events. To publish an event, use Firebase Console or a trusted Admin SDK to create a document in `campusEvents` with `published: true`, `title`, `organizer`, `description`, and the organizer's HTTPS `url`. Optional filters use `region` (`india` or `global`), `category` (`algo`, `ai`, `gov`, `cyber`, `web3`, or `space`), and `format` (`online` or `in-person`).
- DareDrop accepts MP4, MOV, and WebM files up to 100 MB from accounts with verified email. Videos are stored in Firebase Cloud Storage with owner-only access.
- Study Vault notes and media previews stay on the current page. UniAI provides worked examples.

## Firebase deployment

1. Confirm the production project using `/__/firebase/init.json` on the target site. The configured site defaults in `.firebaserc` are separate from this check.
2. Enable **Email/Password** and **Google** in Firebase Authentication. Add the Hosting domain to **Authorized domains**. Set the password policy to **Require** with a 12-character minimum. Enable email enumeration protection.
3. Provision Firestore and the default Cloud Storage bucket. Review the deployment in a staging project. The proposed rules replace public legacy access to Firestore and Realtime Database. The web app no longer needs those legacy paths. Inventory any mobile or other deployed clients that still use them before deploying the rules to a shared project. Existing data is not deleted or imported by these changes.
4. Deploy the web app and rules to the intended Firebase project after the compatibility check.

   ```bash
   firebase deploy --only hosting,firestore:rules,database,storage --project PROJECT_ID
   ```

The web app deliberately ignores browser profiles and team data created by the old demo. Existing Firebase accounts can sign in with their configured provider. The legacy Netlify demo API is retired.

The Firebase Hosting configuration endpoint must be available on the same origin. When testing locally, use Firebase emulators for Authentication, Firestore, and Storage with a test project.

## License

MIT License © 2026 Newton's Lobby Team & Contributors.
