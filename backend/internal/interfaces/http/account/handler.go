package interfaceshttpaccount

import (
	"log/slog"
	"net/http"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/domain/account"
	"thoth/backend/internal/interfaces/http/middleware"
	"thoth/backend/internal/interfaces/http/respond"
)

type Handler struct {
	service *applicationaccount.Service
	limits  *interfaceshttpmiddleware.RateLimiter
}

func New(service *applicationaccount.Service) Handler {
	return Handler{service: service, limits: interfaceshttpmiddleware.NewRateLimiter()}
}

func (h Handler) Login(w http.ResponseWriter, r *http.Request) {
	if !h.limits.Allow(w, "login:"+interfaceshttpmiddleware.ClientIP(r), 20) {
		rateLimited(w, r, "login_ip")
		return
	}
	var in loginRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	if !h.limits.Allow(w, "email:"+domainaccount.NormalizeEmail(in.Email), 10) {
		rateLimited(w, r, "login_email")
		return
	}
	result, err := h.service.Login(r.Context(), in.Email, in.Password)
	interfaceshttprespond.RespondContext(r.Context(), w, http.StatusOK, authResult(result), err)
}

func (h Handler) Register(w http.ResponseWriter, r *http.Request) {
	if !h.limits.Allow(w, "register:"+interfaceshttpmiddleware.ClientIP(r), 10) {
		rateLimited(w, r, "register_ip")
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

func rateLimited(w http.ResponseWriter, r *http.Request, scope string) {
	slog.WarnContext(r.Context(), "rate limit exceeded", "scope", scope, "client_ip", interfaceshttpmiddleware.ClientIP(r), "retry_after", w.Header().Get("Retry-After"))
	interfaceshttprespond.Failure(w, 429)
}
