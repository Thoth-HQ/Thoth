package infrastudio

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"

	"thoth/backend/internal/domain/studio"
	"thoth/backend/internal/domain/study"
)

type origin int

const (
	news origin = iota
	rss
	youtube
)

var articlePath = regexp.MustCompile("^/(?:artikel/([0-9]+)(?:-[^/]+)?|l/([0-9]+))/?$")

func secureURL(u *url.URL) bool {
	if u == nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" || strings.HasSuffix(u.Host, ":") || u.Port() != "" && u.Port() != "443" {
		return false
	}
	return true
}

func allowed(u *url.URL, o origin) bool {
	if !secureURL(u) {
		return false
	}
	host := strings.ToLower(u.Hostname())
	switch o {
	case news:
		return (host == "nos.nl" || host == "www.nos.nl") && articlePath.MatchString(u.Path)
	case youtube:
		return host == "www.youtube.com" || host == "youtube.com"
	case rss:
		return host == "feeds.nos.nl"
	}
	return false
}

var shared = netip.MustParsePrefix("100.64.0.0/10")

func public(ip netip.Addr) bool {
	ip = ip.Unmap()
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !shared.Contains(ip) && ip.Zone() == ""
}

func dial(ctx context.Context, network, address string) (net.Conn, error) {
	host, port, err := net.SplitHostPort(address)
	if err != nil || port != "443" {
		return nil, domainstudy.ErrInvalidInput
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, err
	}
	for _, ip := range ips {
		if !public(ip) {
			return nil, domainstudy.ErrInvalidInput
		}
	}
	var dialer net.Dialer
	for _, ip := range ips {
		conn, e := dialer.DialContext(ctx, network, net.JoinHostPort(ip.Unmap().String(), port))
		if e == nil {
			return conn, nil
		}
		err = e
	}
	if err == nil {
		err = errors.New("no public address")
	}
	return nil, err
}

type Client struct{ transport http.RoundTripper }

func NewClient() *Client {
	return &Client{transport: &http.Transport{DialContext: dial, DisableKeepAlives: true, MaxResponseHeaderBytes: 1 << 20}}
}

func (c *Client) request(ctx context.Context, o origin, raw string, payload []byte) ([]byte, *url.URL, error) {
	method := http.MethodGet
	if payload != nil {
		method = http.MethodPost
	}
	req, err := http.NewRequestWithContext(ctx, method, raw, bytes.NewReader(payload))
	if err != nil || !allowed(req.URL, o) {
		return nil, nil, domainstudy.ErrInvalidInput
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	client := http.Client{Transport: c.transport, Timeout: 10 * time.Second, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) > 3 || !allowed(r.URL, o) {
			return domainstudy.ErrInvalidInput
		}
		return nil
	}}
	res, err := client.Do(req)
	if err != nil {
		if !errors.Is(err, domainstudy.ErrInvalidInput) && !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			return nil, nil, fmt.Errorf("%w: %w", domainstudio.ErrUpstream, err)
		}
		return nil, nil, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, nil, fmt.Errorf("%w: status %d", domainstudio.ErrUpstream, res.StatusCode)
	}
	const capBytes = 2 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, capBytes+1))
	if err != nil {
		if !errors.Is(err, context.Canceled) && !errors.Is(err, context.DeadlineExceeded) {
			return nil, nil, fmt.Errorf("%w: %w", domainstudio.ErrUpstream, err)
		}
		return nil, nil, err
	}
	if len(body) > capBytes {
		return nil, nil, fmt.Errorf("%w: payload too large", domainstudio.ErrUpstream)
	}
	return body, res.Request.URL, nil
}
