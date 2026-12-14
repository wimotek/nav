package probe

import "testing"

func TestAggregateHealthFourStates(t *testing.T) {
	t.Run("all evaluated ok with skipped intranet", func(t *testing.T) {
		agg := AggregateHealth([]EndpointCheckResult{
			{URL: "https://a.example.com", IsDefault: true, HealthStatus: "ok", StatusCode: 200},
			{URL: "http://10.0.0.2", IsDefault: false, SkipHealthCheck: true, HealthStatus: "skipped"},
		})
		if agg.Status != "ok" || agg.OKCount != 1 || agg.SkippedCount != 1 {
			t.Fatalf("unexpected ok aggregate: %+v", agg)
		}
	})

	t.Run("partial outage produces degraded 4th state", func(t *testing.T) {
		agg := AggregateHealth([]EndpointCheckResult{
			{URL: "https://a.example.com", IsDefault: true, HealthStatus: "ok", StatusCode: 200},
			{URL: "https://b.example.com", IsDefault: false, HealthStatus: "unreachable", StatusCode: 503, Error: "HTTP 503"},
		})
		if agg.Status != "degraded" || agg.OKCount != 1 || agg.UnreachableCount != 1 || agg.DefaultUnreachable {
			t.Fatalf("unexpected degraded aggregate: %+v", agg)
		}
	})

	t.Run("default unreachable with healthy backup produces degraded with default flag", func(t *testing.T) {
		agg := AggregateHealth([]EndpointCheckResult{
			{URL: "https://a.example.com", IsDefault: true, HealthStatus: "unreachable", StatusCode: 502, Error: "HTTP 502"},
			{URL: "https://b.example.com", IsDefault: false, HealthStatus: "ok", StatusCode: 200},
		})
		if agg.Status != "degraded" || !agg.DefaultUnreachable {
			t.Fatalf("unexpected default-down degraded aggregate: %+v", agg)
		}
	})

	t.Run("all unreachable produces unreachable", func(t *testing.T) {
		agg := AggregateHealth([]EndpointCheckResult{
			{URL: "https://a.example.com", IsDefault: true, HealthStatus: "unreachable", StatusCode: 500, Error: "HTTP 500"},
			{URL: "https://b.example.com", IsDefault: false, HealthStatus: "unreachable", Error: "timeout"},
		})
		if agg.Status != "unreachable" || agg.UnreachableCount != 2 {
			t.Fatalf("unexpected unreachable aggregate: %+v", agg)
		}
	})

	t.Run("all skipped produces unknown", func(t *testing.T) {
		agg := AggregateHealth([]EndpointCheckResult{
			{URL: "http://10.0.0.2", IsDefault: true, SkipHealthCheck: true, HealthStatus: "skipped"},
		})
		if agg.Status != "unknown" || agg.SkippedCount != 1 {
			t.Fatalf("unexpected unknown aggregate: %+v", agg)
		}
	})
}

func TestValidateTargetBlocksCloudMetadata(t *testing.T) {
	if _, err := validateTarget("http://169.254.169.254/latest/meta-data/", true); err == nil {
		t.Fatalf("expected cloud metadata endpoint to be blocked even when allowLan=true")
	}
	if _, err := validateTarget("javascript:alert(1)", true); err == nil {
		t.Fatalf("expected non-http(s) protocol to be rejected")
	}
}
