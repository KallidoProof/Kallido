# Kallido Anchor

Attach a public record to each release artifact. The runner hashes each file and sends its digest, name, optional author and public metadata. Keep private decision inputs in the workspace.

```yaml
- uses: actions/checkout@v4
- uses: KallidoProof/Kallido/github-action@main
  id: anchor
  with:
    api_key: ${{ secrets.KALLIDO_API_KEY }}
    files: 'dist/**/*.zip'
    author: example-release
    metadata: '{"actor":"example-release","action":"package"}'
- uses: actions/upload-artifact@v4
  with:
    name: records
    path: ${{ steps.anchor.outputs.record_json }}
```

A successful submission can still be pending. Inspect `status` and `chain` in the manifest, or open a link from `record_urls`. The first accepted file sets `record_id`, `hash` and `record_url`. For all files use `record_ids`, `badge_urls` and `badge_markdown`.

The step reports `anchored_count`, `failed_count` and a short `summary`. Use `fail_on_error: 'false'` to keep the job running after a file fails. Set `max_retries` to cap HTTP attempts or `api_url` to select a service origin. The runner needs Bash, jq, curl and sha256sum.
