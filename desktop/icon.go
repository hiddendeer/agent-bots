package main

import _ "embed"

//go:generate go run ./cmd/genicon

//go:embed assets/guse-icon.png
var appIconPNG []byte

//go:embed assets/guse-icon.svg
var appIconSVG []byte
