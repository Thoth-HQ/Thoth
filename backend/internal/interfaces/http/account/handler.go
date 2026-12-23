package interfaceshttpaccount

import (
	"errors"
	"log/slog"
	"net/http"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/infra/metrics"
	"thoth/backend/internal/interfaces/http/middleware"
	"thoth/backend/internal/interfaces/http/respond"
)

type Handler struct {
	metrics *inframetrics.Metrics
	service *applicationaccount.Service
	limits  *interfaceshttpmiddleware.RateLimiter
}

func New(service *applicationaccount.Service) Handler {
	return Handler{service: service, limits: interfaceshttpmiddleware.NewRateLimiter()}
}

func (h Handler) WithMetrics(m *inframetrics.Metrics) Handler {
	h.metrics = m
	return h
}

func (h Handler) Login(w http.ResponseWriter, r *http.Request) {
	if !h.limits.Allow(w, "login:"+interfaceshttpmiddleware.ClientIP(r), 20) {
		h.rateLimited(w, r, "login_ip")
		return
	}
	var in loginRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	if !h.limits.Allow(w, "email:"+domainaccount.NormalizeEmail(in.Email), 10) {
		h.rateLimited(w, r, "login_email")
		return
	}
	result, err := h.service.Login(r.Context(), in.Email, in.Password)
	switch {
	case err == nil:
		h.metrics.IncLogin("ok")
	case errors.Is(err, domainaccount.ErrInvalidCredentials):
		h.metrics.IncLogin("invalid")
	}
	interfaceshttprespond.RespondContext(r.Context(), w, http.StatusOK, authResult(result), err)
}

func (h Handler) Register(w http.ResponseWriter, r *http.Request) {
	if !h.limits.Allow(w, "register:"+interfaceshttpmiddleware.ClientIP(r), 10) {
		h.rateLimited(w, r, "register_ip")
		return
	}
	var in registerRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	result, err := h.service.Register(r.Context(), in.Email, in.Password, in.DisplayName)
	interfaceshttprespond.RespondContext(r.Context(), w, http.StatusCreated, authResult(result), err)
}

func (h Handler) DemoLogin(w http.ResponseWriter, r *http.Request) {
	if !h.limits.Allow(w, "demo:"+interfaceshttpmiddleware.ClientIP(r), 30) {
		h.rateLimited(w, r, "demo_ip")
		return
	}
	result, reset, err := h.service.LoginDemo(r.Context())
	if err == nil {
		h.metrics.IncLogin("ok")
	}
	interfaceshttprespond.RespondContext(r.Context(), w, http.StatusOK, DemoAuthResult{
		Token: result.Token, User: User(result.User), Reset: reset,
	}, err)
}

func (h Handler) DemoReset(_ http.ResponseWriter, r *http.Request, userID int64) (any, error) {
	if err := h.service.ResetDemo(r.Context(), userID); err != nil {
		return nil, err
	}
	return map[string]bool{"reset": true}, nil
}

func (h Handler) rateLimited(w http.ResponseWriter, r *http.Request, scope string) {
	h.metrics.IncRateLimited(scope)
	slog.WarnContext(r.Context(), "rate limit exceeded", "scope", scope, "client_ip", interfaceshttpmiddleware.ClientIP(r), "retry_after", w.Header().Get("Retry-After"))
	interfaceshttprespond.Failure(w, 429)
}
