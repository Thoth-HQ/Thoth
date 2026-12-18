package interfaceshttpaccount

import (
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
		interfaceshttprespond.Failure(w, 429)
		return
	}
	var in loginRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	if !h.limits.Allow(w, "email:"+domainaccount.NormalizeEmail(in.Email), 10) {
		interfaceshttprespond.Failure(w, 429)
		return
	}
	result, err := h.service.Login(r.Context(), in.Email, in.Password)
	interfaceshttprespond.Respond(w, http.StatusOK, authResult(result), err)
}

func (h Handler) Register(w http.ResponseWriter, r *http.Request) {
	if !h.limits.Allow(w, "register:"+interfaceshttpmiddleware.ClientIP(r), 10) {
		interfaceshttprespond.Failure(w, 429)
		return
	}
	var in registerRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	result, err := h.service.Register(r.Context(), in.Email, in.Password, in.DisplayName)
	interfaceshttprespond.Respond(w, http.StatusCreated, authResult(result), err)
}
