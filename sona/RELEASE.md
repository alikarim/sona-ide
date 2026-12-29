# Release checks

Sona targets Apple silicon Macs. The workbench derives from Code - OSS under MIT. Sona additions and the bundled Elastic Message engine use Apache-2.0. The build also collects dependency license texts from the locked Rust packages into `Contents/Resources/app/ThirdPartyNotices-ElasticMessage.txt`.

Build from clean checkouts at the revisions described in the README. CI uses an ad-hoc signature and scripted hosts. For a distribution candidate use a new output directory and a valid Developer ID Application identity.

```sh
export SONA_SIGN_IDENTITY='Developer ID Application: YOUR ORGANIZATION (TEAMID)'
export SONA_OUT="$PWD/.build/release-candidate"
sh sona/build.sh ../elasticmessage
codesign --verify --deep --strict "$SONA_OUT/Sona.app"
PARTS=1,9,15,16 node sona/agents-test.mjs "$SONA_OUT/Sona.app"
```

Test keychain access, agent startup, resume, model chat and a clean quit on a second Mac. Notarization sends the signed archive to Apple. Run the following only for an approved distribution candidate with a configured Keychain profile. Check for an accepted result before stapling.

```sh
ditto -c -k --keepParent "$SONA_OUT/Sona.app" "$SONA_OUT/submission.zip"
xcrun notarytool submit "$SONA_OUT/submission.zip" --keychain-profile Sona --wait
xcrun stapler staple "$SONA_OUT/Sona.app"
xcrun stapler validate "$SONA_OUT/Sona.app"
spctl --assess --type execute --verbose "$SONA_OUT/Sona.app"
ditto -c -k --keepParent "$SONA_OUT/Sona.app" "$SONA_OUT/Sona.zip"
```

## Proposed GitHub metadata

**About** — Local-first IDE for coordinating coding agents and local models on macOS, built on Code - OSS and Elastic Message.

**Topics** — `developer-tools`, `ide`, `coding-agents`, `local-llm`, `multi-agent`, `macos`, `code-oss`, `elastic-message`

**Website** — [Sona setup and screenshots](https://github.com/alikarim/sona-ide#readme)
