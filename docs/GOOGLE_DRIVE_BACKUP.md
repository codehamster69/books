# Google Drive backup: the Google side

Ledra can store backups straight in a user's Google Drive (`main/offsite.ts`,
`backend/backup/`). It signs in with an OAuth client in the owner's Google
Cloud project **Ledra** (`ledra-518513`), made on 22 December 2026. Until its
secret is set at build time, the Google button is hidden and users pick a
folder instead.

- The client is of type **Desktop app**; its id is in `main/offsite.ts`.
- Its secret is the GitHub Actions secret `LEDRA_GOOGLE_CLIENT_SECRET`, used
  by the release workflow. It ends up inside the installers; Google does not
  treat a desktop app's secret as confidential, and sign-in is protected with
  PKCE. To try it locally, set the same variable when running `yarn build`.
- The only scope is `.../auth/drive.file`. It is non-sensitive: the app sees
  the files it made and nothing else.
- The app must stay **In production** (Google Auth Platform > Audience). In
  "Testing", every sign-in stops working after 7 days.
- Home page `https://ledra.hokora.xyz`, privacy policy
  `https://ledra.hokora.xyz/privacy`. Search Console proves who owns the
  site through `website/public/google2fd3cce40bdab5b5.html`: don't delete it,
  or Google stops showing Ledra's name at sign-in.

Keep this Google Cloud project for good: `drive.file` access belongs to the
project, so a new one could not see backups made with the old one.
