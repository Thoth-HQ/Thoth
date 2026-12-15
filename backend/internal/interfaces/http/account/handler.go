package interfaceshttpaccount

import (
	"net/http"

	"thoth/backend/internal/application/account"
	"thoth/backend/internal/interfaces/http/respond"
)

type Handler struct {
	service *applicationaccount.Service
}

func New(service *applicationaccount.Service) Handler {
	return Handler{service: service}
}

func (h Handler) Login(w http.ResponseWriter, r *http.Request) {
	var in loginRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	result, err := h.service.Login(r.Context(), in.Email, in.Password)
	interfaceshttprespond.Respond(w, http.StatusOK, authResult(result), err)
}

func (h Handler) Register(w http.ResponseWriter, r *http.Request) {
	var in registerRequest
	if !interfaceshttprespond.DecodeStrict(w, r, &in) {
		interfaceshttprespond.Failure(w, http.StatusBadRequest)
		return
	}
	result, err := h.service.Register(r.Context(), in.Email, in.Password, in.DisplayName)
	interfaceshttprespond.Respond(w, http.StatusCreated, authResult(result), err)
}
