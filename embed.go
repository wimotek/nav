// Package nav embeds the compiled frontend so the Go binary is a single file.
package nav

import "embed"

//go:embed web/dist
var WebFS embed.FS
