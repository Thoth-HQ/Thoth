package inframetrics

import (
	"context"
	"errors"
	"net"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type Metrics struct {
	registry                                                        *prometheus.Registry
	requests                                                        *prometheus.CounterVec
	duration                                                        *prometheus.HistogramVec
	inFlight                                                        prometheus.Gauge
	panics                                                          prometheus.Counter
	rateLimited, apiRateLimited, login, study, replays, vision, tts counters
	upstream                                                        map[string]counters
	upstreamDuration                                                map[string]prometheus.Observer
}

// Only the declared label values can create time series.
type counters map[string]prometheus.Counter

func (c counters) inc(value string) {
	if counter := c[value]; counter != nil {
		counter.Inc()
	}
}

func New() *Metrics {
	reg := prometheus.NewRegistry()
	fixed := func(name, help, label string, values ...string) counters {
		vec := prometheus.NewCounterVec(prometheus.CounterOpts{Name: name, Help: help}, []string{label})
		reg.MustRegister(vec)
		c := make(counters, len(values))
		for _, v := range values {
			c[v] = vec.WithLabelValues(v)
		}
		return c
	}
	requests := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "thoth_upstream_requests_total", Help: "Upstream attempts by provider and outcome.",
	}, []string{"provider", "outcome"})
	duration := prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name: "thoth_upstream_duration_seconds", Help: "Upstream attempt duration including response processing.",
		Buckets: []float64{0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20, 30},
	}, []string{"provider"})
	reg.MustRegister(requests, duration)
	events := []string{"learn_graduate", "review_submit", "sprint_finish", "practice_attempt"}
	m := &Metrics{
		upstream:         make(map[string]counters),
		upstreamDuration: make(map[string]prometheus.Observer),
		registry:         reg,
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "thoth_http_requests_total", Help: "Completed API requests.",
		}, []string{"method", "route", "status_class"}),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "thoth_http_request_duration_seconds", Help: "API request duration in seconds.",
			Buckets: []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30},
		}, []string{"method", "route"}),
		inFlight:       prometheus.NewGauge(prometheus.GaugeOpts{Name: "thoth_http_requests_in_flight", Help: "API requests currently being served."}),
		panics:         prometheus.NewCounter(prometheus.CounterOpts{Name: "thoth_http_panics_total", Help: "Recovered HTTP panics."}),
		rateLimited:    fixed("thoth_auth_rate_limited_total", "Authentication requests rejected by rate limits.", "scope", "login_ip", "login_email", "register_ip", "auth_fail_ip", "demo_ip"),
		apiRateLimited: fixed("thoth_api_rate_limited_total", "Authenticated API requests rejected by per-user rate limits.", "scope", "user_export", "user_search", "user_tts", "demo_reset"),
		login:          fixed("thoth_auth_login_total", "Login attempts by credential outcome.", "outcome", "ok", "invalid"),
		study:          fixed("thoth_study_events_total", "Applied study mutations.", "event", events...),
		replays:        fixed("thoth_study_replays_total", "Successful study requests with no new mutation.", "event", events...),
		vision:         fixed("thoth_vision_requests_total", "Vision enhancement requests.", "outcome", "ok", "quota_exceeded", "unavailable"),
		tts:            fixed("thoth_tts_syntheses_total", "Azure speech synthesis attempts.", "outcome", "ok", "error"),
	}
	for _, provider := range []string{"vision", "azure_tts"} {
		m.upstream[provider] = make(counters)
		for _, outcome := range []string{"ok", "timeout", "canceled", "network", "http_error", "invalid_response"} {
			m.upstream[provider][outcome] = requests.WithLabelValues(provider, outcome)
		}
		m.upstreamDuration[provider] = duration.WithLabelValues(provider)
	}
	reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
		m.requests, m.duration, m.inFlight, m.panics)
	return m
}

func (m *Metrics) Handler() http.Handler {
	if m == nil {
		return http.NotFoundHandler()
	}
	return promhttp.HandlerFor(m.registry, promhttp.HandlerOpts{})
}

// route must be a router pattern or the unmatched sentinel.
func (m *Metrics) ObserveHTTP(method, route string, status int, elapsed time.Duration) {
	if m == nil || status < 200 || status >= 600 {
		return
	}
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPut, http.MethodPatch,
		http.MethodDelete, http.MethodConnect, http.MethodOptions, http.MethodTrace:
	default:
		method = "OTHER"
	}
	classes := [...]string{2: "2xx", 3: "3xx", 4: "4xx", 5: "5xx"}
	m.requests.WithLabelValues(method, route, classes[status/100]).Inc()
	m.duration.WithLabelValues(method, route).Observe(elapsed.Seconds())
}

func (m *Metrics) IncInFlight() {
	if m != nil {
		m.inFlight.Inc()
	}
}

func (m *Metrics) DecInFlight() {
	if m != nil {
		m.inFlight.Dec()
	}
}

func (m *Metrics) IncPanic() {
	if m != nil {
		m.panics.Inc()
	}
}

func (m *Metrics) IncRateLimited(scope string) {
	if m != nil {
		m.rateLimited.inc(scope)
	}
}

func (m *Metrics) IncAPIRateLimited(scope string) {
	if m != nil {
		m.apiRateLimited.inc(scope)
	}
}

func (m *Metrics) IncLogin(outcome string) {
	if m != nil {
		m.login.inc(outcome)
	}
}

func (m *Metrics) IncStudyEvent(event string) {
	if m != nil {
		m.study.inc(event)
	}
}

func (m *Metrics) IncStudyReplay(event string) {
	if m != nil {
		m.replays.inc(event)
	}
}

func (m *Metrics) ObserveUpstream(provider, outcome string, elapsed time.Duration) {
	if m == nil {
		return
	}
	if counter := m.upstream[provider][outcome]; counter != nil {
		counter.Inc()
		m.upstreamDuration[provider].Observe(elapsed.Seconds())
	}
}

func TransportOutcome(err error) string {
	var netErr net.Error
	switch {
	case errors.Is(err, context.DeadlineExceeded), errors.As(err, &netErr) && netErr.Timeout():
		return "timeout"
	case errors.Is(err, context.Canceled):
		return "canceled"
	default:
		return "network"
	}
}

// BodyReadOutcome classifies response body read errors; non-timeout failures are invalid responses.
func BodyReadOutcome(err error) string {
	if outcome := TransportOutcome(err); outcome != "network" {
		return outcome
	}
	return "invalid_response"
}

func (m *Metrics) IncVision(outcome string) {
	if m != nil {
		m.vision.inc(outcome)
	}
}

func (m *Metrics) IncTTSSynthesis(outcome string) {
	if m != nil {
		m.tts.inc(outcome)
	}
}

type PoolStatsProvider interface {
	Stat() *pgxpool.Stat
}

type poolCollector struct {
	pool                                     PoolStatsProvider
	acquired, idle, total, max               *prometheus.Desc
	acquire, canceled, empty, wait, duration *prometheus.Desc
}

func (m *Metrics) RegisterDBPool(pool PoolStatsProvider) {
	if m == nil || pool == nil {
		return
	}
	desc := func(name, help string) *prometheus.Desc {
		return prometheus.NewDesc("thoth_db_pool_"+name, help, nil, nil)
	}
	m.registry.MustRegister(&poolCollector{
		pool:     pool,
		acquired: desc("acquired_conns", "Connections currently acquired."),
		idle:     desc("idle_conns", "Idle connections."),
		total:    desc("total_conns", "Total pool connections."),
		max:      desc("max_conns", "Configured pool capacity."),
		acquire:  desc("acquire_total", "Successful connection acquisitions."),
		canceled: desc("canceled_acquire_total", "Canceled connection acquisitions."),
		wait:     desc("empty_acquire_wait_seconds_total", "Total time waiting for a connection from an empty pool in seconds."),
		empty:    desc("empty_acquire_total", "Successful acquisitions that waited for a connection."),
		duration: desc("acquire_duration_seconds_total", "Total time spent acquiring connections in seconds."),
	})
}

func (c *poolCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, d := range []*prometheus.Desc{c.acquired, c.idle, c.total, c.max, c.acquire, c.canceled, c.empty, c.wait, c.duration} {
		ch <- d
	}
}

func (c *poolCollector) Collect(ch chan<- prometheus.Metric) {
	s := c.pool.Stat()
	ch <- prometheus.MustNewConstMetric(c.acquired, prometheus.GaugeValue, float64(s.AcquiredConns()))
	ch <- prometheus.MustNewConstMetric(c.idle, prometheus.GaugeValue, float64(s.IdleConns()))
	ch <- prometheus.MustNewConstMetric(c.total, prometheus.GaugeValue, float64(s.TotalConns()))
	ch <- prometheus.MustNewConstMetric(c.max, prometheus.GaugeValue, float64(s.MaxConns()))
	ch <- prometheus.MustNewConstMetric(c.acquire, prometheus.CounterValue, float64(s.AcquireCount()))
	ch <- prometheus.MustNewConstMetric(c.canceled, prometheus.CounterValue, float64(s.CanceledAcquireCount()))
	ch <- prometheus.MustNewConstMetric(c.wait, prometheus.CounterValue, s.EmptyAcquireWaitTime().Seconds())
	ch <- prometheus.MustNewConstMetric(c.empty, prometheus.CounterValue, float64(s.EmptyAcquireCount()))
	ch <- prometheus.MustNewConstMetric(c.duration, prometheus.CounterValue, s.AcquireDuration().Seconds())
}
