package inframetrics

import (
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

type Metrics struct {
	registry                               *prometheus.Registry
	requests                               *prometheus.CounterVec
	duration                               *prometheus.HistogramVec
	inFlight                               prometheus.Gauge
	panics                                 prometheus.Counter
	rateLimited, login, study, vision, tts counters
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
	m := &Metrics{
		registry: reg,
		requests: prometheus.NewCounterVec(prometheus.CounterOpts{
			Name: "thoth_http_requests_total", Help: "Completed API requests.",
		}, []string{"method", "route", "status_class"}),
		duration: prometheus.NewHistogramVec(prometheus.HistogramOpts{
			Name: "thoth_http_request_duration_seconds", Help: "API request duration in seconds.",
			Buckets: []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30},
		}, []string{"method", "route"}),
		inFlight:    prometheus.NewGauge(prometheus.GaugeOpts{Name: "thoth_http_requests_in_flight", Help: "API requests currently being served."}),
		panics:      prometheus.NewCounter(prometheus.CounterOpts{Name: "thoth_http_panics_total", Help: "Recovered HTTP panics."}),
		rateLimited: fixed("thoth_auth_rate_limited_total", "Authentication requests rejected by rate limits.", "scope", "login_ip", "login_email", "register_ip"),
		login:       fixed("thoth_auth_login_total", "Login attempts by credential outcome.", "outcome", "ok", "invalid"),
		study:       fixed("thoth_study_events_total", "Successful study requests.", "event", "learn_graduate", "review_submit", "sprint_finish", "practice_attempt"),
		vision:      fixed("thoth_vision_requests_total", "Vision enhancement requests.", "outcome", "ok", "quota_exceeded", "unavailable"),
		tts:         fixed("thoth_tts_syntheses_total", "Uncached audio syntheses and lookup errors.", "outcome", "ok", "error"),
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
	pool                                        PoolStatsProvider
	acquired, idle, total, max, empty, duration *prometheus.Desc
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
		empty:    desc("empty_acquire_total", "Successful acquisitions that waited for a connection."),
		duration: desc("acquire_duration_seconds_total", "Total time spent acquiring connections in seconds."),
	})
}

func (c *poolCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, d := range []*prometheus.Desc{c.acquired, c.idle, c.total, c.max, c.empty, c.duration} {
		ch <- d
	}
}

func (c *poolCollector) Collect(ch chan<- prometheus.Metric) {
	s := c.pool.Stat()
	ch <- prometheus.MustNewConstMetric(c.acquired, prometheus.GaugeValue, float64(s.AcquiredConns()))
	ch <- prometheus.MustNewConstMetric(c.idle, prometheus.GaugeValue, float64(s.IdleConns()))
	ch <- prometheus.MustNewConstMetric(c.total, prometheus.GaugeValue, float64(s.TotalConns()))
	ch <- prometheus.MustNewConstMetric(c.max, prometheus.GaugeValue, float64(s.MaxConns()))
	ch <- prometheus.MustNewConstMetric(c.empty, prometheus.CounterValue, float64(s.EmptyAcquireCount()))
	ch <- prometheus.MustNewConstMetric(c.duration, prometheus.CounterValue, s.AcquireDuration().Seconds())
}
