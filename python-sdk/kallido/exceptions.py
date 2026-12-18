"""HTTP and policy failures returned by the client."""


class KallidoError(Exception):
    def __init__(self, message: str, status_code: int = 0, response: object = None) -> None:
        super().__init__(message)
        self.message, self.status_code, self.response = message, status_code, response
        problem = response.get("error") if isinstance(response, dict) else None
        fields = problem if isinstance(problem, dict) else {}
        self.code = fields.get("code")
        self.param = fields.get("param")
        self.retry_after = fields.get("retry_after")


class _FixedStatusError(KallidoError):
    status: int
    description: str

    def __init__(self, message: str = "", response: object = None) -> None:
        super().__init__(message or self.description, self.status, response)


class NotFoundError(_FixedStatusError):
    status, description = 404, "Resource not found"


class RateLimitError(_FixedStatusError):
    status, description = 429, "Rate limit exceeded"


class ValidationError(_FixedStatusError):
    status, description = 400, "Invalid request data"


class AuthenticationError(KallidoError):
    def __init__(
        self,
        message: str = "Invalid or missing API key",
        response: object = None,
        status_code: int = 401,
    ) -> None:
        super().__init__(message, status_code, response)


class ConflictError(KallidoError):
    def __init__(
        self, message: str = "Conflicting resource", record_id: str = "", response: object = None
    ) -> None:
        super().__init__(message, 409, response)
        self.record_id = record_id


class ServerError(KallidoError):
    def __init__(
        self,
        message: str = "Internal server error",
        status_code: int = 500,
        response: object = None,
    ) -> None:
        super().__init__(message, status_code, response)


class PolicyIncidentError(KallidoError):
    """Raised when a compliance gate blocks execution due to a policy incident."""

    def __init__(
        self,
        message: str = "Policy compliance check failed",
        decision_id: str = "",
        incidents: object = None,
    ) -> None:
        super().__init__(message)
        self.decision_id = decision_id
        self.incidents = incidents or []


class PaymentRequired(KallidoError):
    """Payment details are available in response."""


class TrialExhausted(PaymentRequired):
    """The trial has no writes left."""
