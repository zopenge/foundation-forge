# @openge/forge-artifact-publish-cloudflare-pages

Cloudflare Pages Direct Upload for static artifacts. The package works with Web APIs in Workers and Node.js and uses an explicit fetch owner.

- Create a session with `createPagesSession`. Supply the account, project, API token, limits, and a transport factory. Request authorization and pacing hooks belong to the host. The factory runs on the first request.
- Use `preparePagesAsset` and `uploadAsset` when each verified file has its own durable claim. Use `uploadAssets` for a bounded set of lazy file sources. Supply exact file lengths and SHA-256 values from the host's verified manifest. Each read is limited to its declared file and occurs after the preceding batch has been flushed if that batch has no space for the file.
- Use `checkAsset` to observe the original fixed key after an uncertain upload. `pagesAssetKey` computes the key independently. `pagesAssetIndexBody` gives the stable registration bytes for a single key.
- Set the deployment's `publicationId` before the first write. For Preview, supply the explicit preview branch. For Production, the session selects the project's actual production branch. `submitDeployment` sends a single create and returns only the accepted ID.
- Use `observeDeployment` with the same publication identity and the accepted ID when available. A temporarily missing accepted deployment stays pending. An incomplete or ambiguous listing fails with a `PagesError`. A confirmed observation includes the immutable deployment origin under the project's provider-assigned subdomain and the actual provider stage.

With `@openge/forge-artifact-publish`, persist the operation claim with its binding before invoking any mutation. Use a fresh observer for an uncertain operation. An `absent` listing describes the provider listing at the observation time. Keep the original binding and continue observation.

Upload batch limits count complete UTF-8 JSON request bytes. Response limits count actual decoded bytes. The caller owns source integrity and the preparation of static asset paths and header policies. A session counts every submitted request and takes a new upload token when a fresh session first needs one.

Call `close({ timeoutMilliseconds })` when finished. The session aborts owned work, waits for requests and body cleanup, and requires the transport to confirm closure. It returns `unconfirmed` if cleanup fails or remains incomplete at the deadline. A transport wrapping a borrowed platform fetch can acknowledge immediate closure of its empty transport scope. The session still tracks the requests and body readers it started.

[Cloudflare Pages Direct Upload](https://developers.cloudflare.com/pages/get-started/direct-upload/)
