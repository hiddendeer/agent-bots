# Third-Party Notices

This directory (`desktop/`) depends on the following open-source packages.

## github.com/egoist/mygo

- **Version**: `v0.7.4` (exact pin in `go.mod` / `go.sum`)
- **Upstream**: https://github.com/egoist/mygo
- **Tag / Commit**: `refs/tags/v0.7.4` (`9bd34e1eb9525d9a1fe698aadc964c49c8ff8e7e`)
- **License**: MIT License

```text
MIT License

Copyright (c) 2026 MyGo contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## golang.org/x/sys

- **Version**: `v0.48.0` (exact pin in `go.mod` / `go.sum`)
- **Upstream**: https://go.googlesource.com/sys
- **License**: BSD-3-Clause

## Design Notes

Sidecar supervision, Windows job-object containment, hidden console spawning, and single-instance locking patterns are adapted independently for `agent-bots-pi` without copying external brand assets or unrelated features.
