package interfaceshttpaccount

import (
	"time"

	"thoth/backend/internal/application/account"
)

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type registerRequest struct {
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
}

type User struct {
	ID          int64     `json:"id"`
	Email       string    `json:"email"`
	DisplayName string    `json:"display_name"`
	Role        string    `json:"role"`
	CreatedAt   time.Time `json:"created_at"`
	IsDemo      bool      `json:"is_demo,omitempty"`
}

type AuthResult struct {
	Token string `json:"token"`
	User  User   `json:"user"`
}

type DemoAuthResult struct {
	Token string `json:"token"`
	User  User   `json:"user"`
	Reset bool   `json:"reset"`
}

func authResult(result applicationaccount.AuthResult) AuthResult {
	return AuthResult{Token: result.Token, User: User{ID: result.User.ID, Email: result.User.Email, DisplayName: result.User.DisplayName, Role: result.User.Role, CreatedAt: result.User.CreatedAt, IsDemo: result.User.IsDemo}}
}
