# Changelog: MeetReady for Android

Each release's notes on GitHub come from its section here (`mobile/tool/release_notes.sh`). A tag
`mobile-vX.Y.Z` with no `## X.Y.Z` section, or a version that doesn't match `pubspec.yaml`, fails the release
before anything is built. How to release: [README.md](README.md#releasing).

## 1.0.0

The first release: the host's companion to [meetreadyv2.vercel.app](https://meetreadyv2.vercel.app).

- **Sign in with your MeetReady account** through your phone's browser, on MeetReady's own consent page. The app
  never sees your Google password, and Disconnect on the web dashboard signs it out at once.
- **Your week on your own clock:** every booking, team meetings included, on the timezone set in MeetReady, even
  when the phone is somewhere else. Pull to refresh; it refreshes by itself when you come back to it.
- **A booking's details:** the guest, their time where they are, their notes and answers, and the AI brief
  (labelled as written by AI). Join the Google Meet or email the guest in one tap.
- **Cancel, or mark a no-show,** when the server says you can. The guest is emailed as on the web.
- **Notifications** when someone books, moves or cancels: the meeting type, the guest's name and the time, never
  their notes. A tap opens the booking. Not for changes you made yourself.

Android 7.0 or newer, on a 64-bit ARM phone (almost every phone from recent years).
