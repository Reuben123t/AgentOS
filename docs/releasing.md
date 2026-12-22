# Maintainer release checklist

1. Review the diff and changelog. Confirm the license decision, redistribution rights for media and release notes. Never release secrets, private logs or setup files from a running device.
2. Synchronize root and workspace package versions, Tauri config and Cargo manifest with the intended version. Regenerate and review both lockfiles. Build and test from a clean checkout. Confirm CI, `npm run verify`, `npm run test:ui`, dependency review and native smoke tests on both platforms.
3. Only after approval, push a semantic version tag such as `vX.Y.Z`. The release workflow builds Windows and Linux and expects one AppImage, DEB, EXE and MSI. It generates `SHA256SUMS-desktop`. The release job alone has repository write access. Manual dispatch checks out the selected tag, not the latest branch head.
4. Verify the published file list, download checksums and clean-machine installs. Existing releases receive new files without overwriting existing ones. If a run stopped mid-upload, compare remote hashes and attach only missing verified files. Never silently replace a shipped binary or move a tag.
5. Build [media](../install-media/README.md) separately. Publish only after verified boot tests, with the exact base versions and separate `SHA256SUMS`. Explain any unsupported hardware paths. Checksums do not replace code signing.
6. If a regression appears, flag the release, document affected versions and recovery steps, and ship a new patch. Restore inventory from the prior private backup if a migration must be reversed.
