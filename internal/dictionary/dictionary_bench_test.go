package dictionary

import (
	"fmt"
	"strings"
	"testing"
)

// synthetic builds n generated entries (not real dictionary data) to size the
// start-up read and a lookup.
func synthetic(n int) string {
	var b strings.Builder
	for i := 0; i < n; i++ {
		fmt.Fprintf(&b, "{\"word\":\"mot%dé\",\"pos\":\"nom\",\"meanings\":[\"first sense of %d\",\"second sense of %d\"]}\n", i, i, i)
	}
	return b.String()
}

// BenchmarkParse200k is the start-up read of a 200,000-entry file.
func BenchmarkParse200k(b *testing.B) {
	text := synthetic(200_000)
	b.SetBytes(int64(len(text)))
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := Parse(strings.NewReader(text)); err != nil {
			b.Fatal(err)
		}
	}
}

// BenchmarkLookup200k is one lookup that needs the accent-insensitive step.
func BenchmarkLookup200k(b *testing.B) {
	d, err := Parse(strings.NewReader(synthetic(200_000)))
	if err != nil {
		b.Fatal(err)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if r := d.Lookup("Mot199999e"); r.Match != MatchAccentFolded {
			b.Fatalf("%+v", r)
		}
	}
}
