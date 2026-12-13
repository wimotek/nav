package model

import "testing"

// now is an arbitrary reference "current time"; freshness is relative to it.
var now = int64(1_000_000_000)

func TestComputeRatingUnreachableBeatsNothing(t *testing.T) {
	// A dead link with no clicks and no check should score 0.
	if got := ComputeRating(503, 0, 0, now); got != 0 {
		t.Fatalf("unreachable+idle = %d, want 0", got)
	}
}

func TestComputeRatingReachableBeatsUnreachable(t *testing.T) {
	healthy := ComputeRating(200, 0, 0, now)
	broken := ComputeRating(503, 0, 0, now)
	if healthy <= broken {
		t.Fatalf("healthy %d should beat broken %d", healthy, broken)
	}
}

func TestComputeRatingMoreClicksRaiseScore(t *testing.T) {
	low := ComputeRating(200, 1, 0, now)
	high := ComputeRating(200, 500, 0, now)
	if high <= low {
		t.Fatalf("more clicks %d should beat few %d", high, low)
	}
}

func TestComputeRatingFreshBeatsStale(t *testing.T) {
	fresh := ComputeRating(200, 0, now-86400, now)   // checked yesterday
	stale := ComputeRating(200, 0, now-40*86400, now) // checked 40 days ago
	if fresh <= stale {
		t.Fatalf("fresh %d should beat stale %d", fresh, stale)
	}
}

func TestComputeRatingBounded(t *testing.T) {
	// Even an extreme, perfectly-healthy entry must not exceed 100.
	got := ComputeRating(200, 1_000_000, now-1, now)
	if got > 100 || got < 0 {
		t.Fatalf("rating %d out of [0,100]", got)
	}
	// And a maximally healthy one should actually be near the top.
	if got < 90 {
		t.Fatalf("perfect entry rated %d, want >= 90", got)
	}
}

func TestComputeRatingNeverProbedIsNeutral(t *testing.T) {
	// last_status==0 (never probed) should sit between dead and healthy.
	never := ComputeRating(0, 0, 0, now)
	dead := ComputeRating(503, 0, 0, now)
	healthy := ComputeRating(200, 0, 0, now)
	if !(dead < never && never < healthy) {
		t.Fatalf("expected dead(%d) < never(%d) < healthy(%d)", dead, never, healthy)
	}
}
