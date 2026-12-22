# Google Drive backup: one-time setup

Ledra can store backups straight in a user's Google Drive (`main/offsite.ts`,
`backend/backup/`). It needs a Google OAuth client, made once by the owner.
Until the client id is set at build time, the Google button is hidden and
users pick a folder instead.

1. In [Google Cloud](https://console.cloud.google.com/), make a project
   and enable the **Google Drive API**.
2. **Google Auth Platform > Branding**: name Ledra, home page
   `https://ledra.hokora.xyz`, privacy policy
   `https://ledra.hokora.xyz/privacy`. Google asks for proof of owning the
   domain through Search Console.
3. **Data access**: add only `.../auth/drive.file`. It is a non-sensitive
   scope: the app sees the files it made and nothing else.
4. **Audience**: External, then **Publish app**. In "Testing", every sign-in
   stops working after 7 days.
5. **Clients**: create one of type **Desktop app**.
6. Save its id and secret as the GitHub Actions secrets
   `LEDRA_GOOGLE_CLIENT_ID` and `LEDRA_GOOGLE_CLIENT_SECRET`, then make a
   release. Google does not treat a desktop app's secret as confidential;
   sign-in is protected with PKCE.

To try it locally, set the same two variables when running `yarn build`.

Keep the same Google Cloud project for good: `drive.file` access belongs to
the project, so a new one could not see backups made with the old one.
