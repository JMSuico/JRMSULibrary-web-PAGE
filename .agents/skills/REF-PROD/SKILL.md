---
name: REF-PROD
description: Safely refactor complex, fragile, or "Don't Touch It" code across ANY language or framework without breaking working flowchains, public contracts, UI structure, or colors—and harden distributed architecture gaps for production. USE WHEN asked to refactor legacy/spaghetti code safely, clean up complex components/services with zero regression, preserve working UI/flows while improving maintainability, or run a production-readiness distributed systems hardening pass (REF-PROD).
---

# REF-PROD: Zero-Regression Refactoring & Production Hardening

Refactor complex, high-risk, or "Don't Touch It" code cleanly across **any programming language or framework** while keeping every working flowchain, API contract, DOM structure, and visual token intact—and verify production distributed-system readiness.

---

## Execution Protocol

Follow these five phases in order. Never skip Phase 1 or Phase 2.

1. **Observe & Map Boundaries**
   - Trace the exact entry points, callers, flowchains, side effects, and outputs of the target module.
   - Explicitly list what is **out of scope**: unrelated functions, sibling modules, working CSS/styles, color palettes, theme tokens, layout classes, and database schemas.
2. **Lock Behavior with Characterization Tests (Zero-Regression Guarantee)**
   - Before moving or renaming a single line, write or run characterization tests that assert the *current* observable behavior (return values, HTTP status codes, JSON shapes, DB writes, rendered DOM text/attributes, error branches).
   - If no test harness exists, create a minimal isolated test or reproducible verification script for the target contract first.
3. **Incremental Refactor Behind a Compatible Facade**
   - Keep public class names, hook signatures, component props, route URLs, and exported symbols identical (or re-export via a thin facade) so callers and flowchains require zero changes.
   - Extract focused helpers, typed DTOs, named enums/constants, and flat guard clauses behind the facade in small steps, re-running characterization tests after each step.
   - **Strict Boundary Isolation**: Never edit unrelated functions, files, or working CSS/UI/colors unless explicitly asked.
4. **Production Distributed Architecture Audit (`REF-PROD` Part 2)**
   - Evaluate the service/module against the 11-point Production Distributed Checklist below and address applicable gaps (or document verified config/infra controls).
5. **Verification Gate**
   - Re-run all characterization, unit, integration, typecheck, and build checks after the final edit.
   - Inspect `git diff` to confirm zero unintended edits to unrelated code, UI styling, or theme tokens.

---

## Part 1: Universal Refactoring Principles (Any Stack)

| # | Principle | Anti-Pattern to Eliminate | Target Pattern |
|---|---|---|---|
| 1 | **Self-Documenting Domain Naming** | Cryptic `d`, `q`, `o`, `c`, `st`, `f`, `er`, `p`, `res` | Full domain nouns/verbs: `products`, `searchQuery`, `order`, `coupon`, `OrderStatus`, `email`, `errorMessage` |
| 2 | **Render-Derived State** | Mirroring props/lists into state via `useEffect` + `setState` | Compute derived/filtered values directly during render (or pure selectors/getters) |
| 3 | **Focused State & Immutable Updaters** | Monolithic state objects with stale `{...f}` closure spreads | Separate focused state variables (or typed reducers) and functional updates `prev => ...` |
| 4 | **Typed Contracts at Boundaries** | `any`, `dynamic`, untyped `dict`/maps across APIs/events | Explicit `interface` / `type` / `record` / `@dataclass` / `struct` DTOs for requests, responses, and events |
| 5 | **Non-Blocking Async & Cancellation** | `.Result`, `.Wait()`, uncancelled fetches, nested `.then()` chains | True `async/await` with `CancellationToken` / `AbortSignal` / `context.Context` and `finally` cleanup |
| 6 | **Flat Guard Clauses** | `>3`-level nested `if/else` pyramids | Early returns on invalid/edge conditions; keep the happy path unindented |
| 7 | **Named Enums & Constants** | Magic numbers/booleans (`st == 1`, `st == 2`, `!0`, `30`) | Named enums and constants (`OrderStatus.PENDING`, `OrderStatus.PAID`, `true`, `REFUND_WINDOW_DAYS`) |
| 8 | **Targeted Writes & Exact Precision** | Full-row `.save()` overwrites; `float` for money | `update_fields=[...]` / explicit column `UPDATE`; `Decimal` or integer minor units for currency |
| 9 | **Explicit Typed Error Handling** | Empty `catch {}`, `except Exception: pass`, swallowed failures | Catch specific expected errors, log with structured context, and surface explicit domain/HTTP errors |

---

## Concrete Before & After Examples

### 1. TypeScript + React (1): Product Inventory & In-Stock Total

**Before ("Don't Touch It" — cryptic names, `useEffect` prop mirroring, `!0` magic literal, noisy inline math):**

```tsx
function Comp({ d, q }: any) {
  const [l, setL] = useState<any[]>([]);
  const [t, setT] = useState(0);

  useEffect(() => {
    const r = d.filter((x: any) => x.n.toLowerCase().includes(q.toLowerCase()) && x.s === !0);
    setL(r);
    let s = 0;
    for (let i = 0; i < r.length; i++) s += r[i].p * r[i].c;
    setT(s);
  }, [d, q]);

  return <div>{l.map((i: any) => <P key={i.id} x={i} />)}<span>{t}</span></div>;
}
```

**After (`ProductInventory` — typed contract, render-derived state, zero redundant `useEffect`):**

```tsx
interface Product {
  id: string;
  name: string;
  price: number;
  quantity: number;
  inStock: boolean;
}

interface ProductInventoryProps {
  products: Product[];
  searchQuery: string;
}

export function ProductInventory({ products, searchQuery }: ProductInventoryProps) {
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const matchingInStockProducts = products.filter(
    (product) =>
      product.inStock &&
      product.name.toLowerCase().includes(normalizedQuery)
  );

  const totalInventoryValue = matchingInStockProducts.reduce(
    (sum, product) => sum + product.price * product.quantity,
    0
  );

  return (
    <div>
      {matchingInStockProducts.map((product) => (
        <ProductCard key={product.id} product={product} />
      ))}
      <span>{totalInventoryValue}</span>
    </div>
  );
}
```

**Why the clean version wins:**
- **Zero stale-render lag:** Eliminating `useEffect` + `setState` removes an extra render pass and guarantees `matchingInStockProducts` and `totalInventoryValue` can never drift out of sync with `products` or `searchQuery`.
- **Compile-time safety:** `Product` and `ProductInventoryProps` catch missing fields or wrong types at build time instead of failing silently on `x.n` or `r[i].p` at runtime.
- **No magic literals:** `product.inStock` replaces `x.s === !0`, and `.reduce` expresses the summation intent directly without manual index mutation.

---

### 2. TypeScript + React (2): Invite Team Member Form

**Before (`Inv` — untyped `any`, stale `{...f}` spread, raw `fetch().then()` without error/abort safety):**

```tsx
function Inv({ o }: any) {
  const [f, setF] = useState<any>({ e: "", r: "u", l: false, er: "" });

  const sub = (ev: any) => {
    ev.preventDefault();
    if (!f.e.includes("@")) return setF({ ...f, er: "bad" });
    setF({ ...f, l: true, er: "" });
    fetch("/api/inv", {
      method: "POST",
      body: JSON.stringify({ e: f.e, r: f.r, o }),
    })
      .then((res) => res.json())
      .then((j) => {
        if (j.ok) setF({ e: "", r: "u", l: false, er: "" });
        else setF({ ...f, l: false, er: j.msg || "err" });
      })
      .catch(() => setF({ ...f, l: false, er: "fail" }));
  };

  return (
    <form onSubmit={sub}>
      <input value={f.e} onChange={(e) => setF({ ...f, e: e.target.value })} />
      <select value={f.r} onChange={(e) => setF({ ...f, r: e.target.value })}>
        <option value="u">U</option>
        <option value="a">A</option>
      </select>
      <button disabled={f.l}>Go</button>
      {f.er && <p>{f.er}</p>}
    </form>
  );
}
```

**After (`InviteMemberForm` — separate focused state, `MemberRole`, `isValidEmail`, `async/await`, `finally`):**

```tsx
type MemberRole = "member" | "admin";

interface InviteMemberFormProps {
  organizationId: string;
  onSuccess?: () => void;
}

const isValidEmail = (email: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

export function InviteMemberForm({ organizationId, onSuccess }: InviteMemberFormProps) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<MemberRole>("member");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedEmail = email.trim();

    if (!isValidEmail(normalizedEmail)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      const response = await fetch("/api/invitations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: normalizedEmail,
          role,
          organizationId,
        }),
      });

      const payload: { ok?: boolean; message?: string } = await response.json();

      if (!response.ok || !payload.ok) {
        setErrorMessage(payload.message ?? "Unable to send invitation.");
        return;
      }

      setEmail("");
      setRole("member");
      onSuccess?.();
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Network error while sending invitation."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit}>
      <input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        aria-label="Member email"
      />
      <select
        value={role}
        onChange={(e) => setRole(e.target.value as MemberRole)}
        aria-label="Member role"
      >
        <option value="member">Member</option>
        <option value="admin">Admin</option>
      </select>
      <button type="submit" disabled={isSubmitting}>
        {isSubmitting ? "Sending..." : "Send Invite"}
      </button>
      {errorMessage && <p role="alert">{errorMessage}</p>}
    </form>
  );
}
```

**Why the clean version wins:**
- **No stale `{...f}` closure overwrites:** Independent state hooks ensure an async completion never clobbers edits made while the request was in flight.
- **Guaranteed loading-state reset:** `finally { setIsSubmitting(false) }` prevents stuck disabled buttons on any branch, including non-2xx HTTP responses (`!response.ok`).
- **Explicit domain & wire hygiene:** `MemberRole`, `isValidEmail`, `Content-Type: application/json`, and `React.FormEvent<HTMLFormElement>` eliminate silent payload corruption and weak `"@"` validation.

---

### 3. Python + Django: Applying a Promo Code & Finalizing an Order

**Before (`proc` — 4-level nesting, magic `st == 1`, float math, blind `save()`, silent `except Exception`):**

```python
def proc(o, c):
    try:
        if o:
            if o.st == 1:
                if c:
                    cp = Coupon.objects.filter(code=c, act=True).first()
                    if cp:
                        if cp.exp > timezone.now():
                            d = o.tot * (cp.pct / 100)
                            if d > cp.max_d:
                                d = cp.max_d
                            o.tot = o.tot - d
                            o.cp = cp
                            o.st = 2
                            o.save()
                            return True
        return False
    except Exception:
        return False
```

**After (`OrderStatus`, `calculate_discount`, `finalize_order` — flat guards, `Decimal`, `update_fields`, explicit errors):**

```python
from decimal import Decimal
import logging
from django.db import DatabaseError, transaction
from django.utils import timezone

logger = logging.getLogger(__name__)


class OrderStatus:
    PENDING = 1
    FINALIZED = 2


class OrderFinalizationError(Exception):
    """Raised when an order or promo code cannot be finalized."""


def calculate_discount(order_total: Decimal, coupon: Coupon) -> Decimal:
    """Compute a capped percentage discount using exact Decimal arithmetic."""
    raw_discount = (order_total * Decimal(coupon.discount_percent)) / Decimal("100")
    capped_discount = min(raw_discount, Decimal(coupon.max_discount))
    return max(Decimal("0.00"), min(capped_discount, order_total))


def finalize_order(order: Order | None, promo_code: str | None) -> Order:
    """Validate optional promo code, apply discount, and persist targeted order fields."""
    if order is None:
        raise OrderFinalizationError("Order is required.")
    if order.status != OrderStatus.PENDING:
        raise OrderFinalizationError("Only pending orders can be finalized.")

    coupon: Coupon | None = None
    discount = Decimal("0.00")

    if promo_code:
        coupon = Coupon.objects.filter(
            code=promo_code.strip(),
            is_active=True,
            expires_at__gt=timezone.now(),
        ).first()
        if coupon is None:
            raise OrderFinalizationError("Promo code is invalid or expired.")
        discount = calculate_discount(Decimal(order.total), coupon)

    try:
        with transaction.atomic():
            order.total = Decimal(order.total) - discount
            order.coupon = coupon
            order.status = OrderStatus.FINALIZED
            order.save(update_fields=["total", "coupon", "status"])
    except DatabaseError as exc:
        logger.exception("Failed to finalize order_id=%s", order.pk)
        raise OrderFinalizationError("Database error finalizing order.") from exc

    return order
```

**Why the clean version wins:**
- **Exact money math:** `Decimal` prevents floating-point penny drift and negative totals (`max(0, min(..., order_total))`).
- **Flat, testable logic:** `calculate_discount` is a pure function; `finalize_order` rejects invalid orders and expired coupons immediately at top level without 5 levels of indentation.
- **Targeted persistence & observability:** `transaction.atomic()` + `update_fields` prevents overwriting concurrent columns, while catching `DatabaseError` specifically logs context instead of hiding bugs under `except Exception: return False`.

---

### 4. C# + ASP.NET Core: Processing an Order Refund

**Before (`RefCtrl` — blocking `.Result`, `dynamic`, magic `st == 2` and `30`, empty `catch {}`):**

```csharp
[ApiController]
[Route("api/ref")]
public class RefCtrl : ControllerBase
{
    private readonly DbCtx _db;
    private readonly PaySvc _p;

    public RefCtrl(DbCtx db, PaySvc p) { _db = db; _p = p; }

    [HttpPost]
    public IActionResult Do([FromBody] dynamic b)
    {
        try
        {
            int id = (int)b.oid;
            var o = _db.Orders.FirstOrDefault(x => x.Id == id);
            if (o != null)
            {
                if (o.St == 2)
                {
                    if ((DateTime.UtcNow - o.Dt).TotalDays <= 30)
                    {
                        var r = _p.Refund(o.TxId, (decimal)b.amt).Result;
                        if (r)
                        {
                            o.St = 3;
                            _db.SaveChanges();
                            return Ok(new { s = "ok" });
                        }
                    }
                }
            }
            return BadRequest();
        }
        catch { return StatusCode(500); }
    }
}
```

**After (`OrderRefundsController` — typed `record` DTOs, `await` + `CancellationToken`, `OrderStatus`, `RefundWindowDays`, flat guards):**

```csharp
public enum OrderStatus
{
    Pending = 1,
    Paid = 2,
    Refunded = 3
}

public sealed record RefundRequest(int OrderId, decimal Amount);
public sealed record RefundResponse(int OrderId, OrderStatus Status, decimal RefundedAmount);

[ApiController]
[Route("api/orders/refunds")]
public sealed class OrderRefundsController : ControllerBase
{
    private const int RefundWindowDays = 30;

    private readonly AppDbContext _dbContext;
    private readonly IPaymentService _paymentService;
    private readonly ILogger<OrderRefundsController> _logger;

    public OrderRefundsController(
        AppDbContext dbContext,
        IPaymentService paymentService,
        ILogger<OrderRefundsController> logger)
    {
        _dbContext = dbContext;
        _paymentService = paymentService;
        _logger = logger;
    }

    [HttpPost]
    public async Task<ActionResult<RefundResponse>> ProcessRefund(
        [FromBody] RefundRequest request,
        CancellationToken cancellationToken)
    {
        if (request.Amount <= 0)
            return BadRequest("Refund amount must be greater than zero.");

        var order = await _dbContext.Orders
            .FirstOrDefaultAsync(o => o.Id == request.OrderId, cancellationToken);

        if (order is null)
            return NotFound($"Order {request.OrderId} was not found.");

        if (order.Status != (int)OrderStatus.Paid)
            return Conflict("Only paid orders can be refunded.");

        if ((DateTime.UtcNow - order.CreatedAtUtc).TotalDays > RefundWindowDays)
            return UnprocessableEntity($"Refund window of {RefundWindowDays} days has expired.");

        if (request.Amount > order.TotalAmount)
            return BadRequest("Refund amount exceeds order total.");

        try
        {
            var succeeded = await _paymentService.RefundAsync(
                order.TransactionId,
                request.Amount,
                cancellationToken);

            if (!succeeded)
                return StatusCode(StatusCodes.Status502BadGateway, "Payment provider declined the refund.");

            order.Status = (int)OrderStatus.Refunded;
            await _dbContext.SaveChangesAsync(cancellationToken);

            return Ok(new RefundResponse(order.Id, OrderStatus.Refunded, request.Amount));
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            return StatusCode(499, "Client closed request.");
        }
        catch (PaymentGatewayException ex)
        {
            _logger.LogError(ex, "Payment gateway failed refund for OrderId={OrderId}", order.Id);
            return StatusCode(StatusCodes.Status502BadGateway, "Upstream payment gateway error.");
        }
    }
}
```

**Why the clean version wins:**
- **No thread-pool deadlocks:** Replacing `.Result` with `async/await` + `CancellationToken` frees request threads under load and aborts downstream calls when clients disconnect.
- **Strong contracts & accurate HTTP semantics:** `RefundRequest` / `RefundResponse` replace `dynamic`, and flat guard clauses map each failure to `400`, `404`, `409`, `422`, or `502` instead of a blanket `400` or silent `500`.
- **Self-documenting domain rules:** `OrderStatus` and `RefundWindowDays` eliminate magic numbers `2`, `3`, and `30`, and typed `PaymentGatewayException` logging preserves root-cause diagnostics.

---

## Cross-Language Translation Table

Use this mapping to apply the exact same `REF-PROD` standards in any remaining stack:

| `REF-PROD` Rule | Go | Java / Spring | Rust | SQL (PostgreSQL / MySQL) |
|---|---|---|---|---|
| **Typed DTOs & Contracts** | Exported `struct` + JSON tags (`json:"order_id"`) | `record` + Bean Validation (`@NotNull`, `@Positive`) | `#[derive(Deserialize, Serialize)] struct` + newtypes | Explicit column lists & `CHECK` / `NOT NULL` constraints (never `SELECT *`) |
| **Named Enums / Constants** | `type OrderStatus int` + `const (StatusPending OrderStatus = 1 ...)` | `enum OrderStatus { PENDING, PAID, REFUNDED }` | `enum OrderStatus { Pending, Paid, Refunded }` | Lookup tables / `ENUM` types + named `COMMENT` or SQL constants |
| **Flat Guard Clauses** | Early `if err != nil { return ... }` at top indentation | Early `throw new DomainException(...)` or `ResponseEntity` returns | Early `return Err(...)` or `?` propagation | Short-circuit CTEs / `WHERE` preconditions before `UPDATE` |
| **Non-Blocking Async & Cancellation** | Pass `ctx context.Context` first to all I/O + `defer cancel()` | `CompletableFuture` / Virtual Threads / WebFlux with timeouts | `async fn` + `tokio::time::timeout` / cancellation tokens | Statement timeouts (`SET LOCAL statement_timeout`) & bounded locks |
| **Targeted Writes & Precision** | Explicit `UPDATE tbl SET status = $1` + `shopspring/decimal` | `BigDecimal` + `@Modifying` targeted column updates | `rust_decimal::Decimal` + explicit `SET col = $1` queries | `NUMERIC(12, 2)` / integer cents + `UPDATE ... SET col = ...` (no blind overwrites) |
| **Explicit Typed Errors** | `fmt.Errorf("...: %w", err)` + `errors.Is` / `errors.As` | `@RestControllerAdvice` + custom `RuntimeException` hierarchy | `thiserror` typed error enums; never `.unwrap()` in prod paths | Explicit `RAISE EXCEPTION` / `ERRCODE` inside `BEGIN ... COMMIT` |

---

## Part 2: Production Distributed Checklist (`REF-PROD` Audit)

Before declaring any backend, API, or full-stack service production-ready, verify all 11 areas:

1. **Scaling**
   - Stateless application instances (sessions/state externalized to Redis or DB, never local memory/disk).
   - Bounded DB/HTTP connection pools and worker concurrency limits so traffic spikes do not exhaust memory or sockets.
2. **Load Balancing**
   - Separate `/healthz` (liveness) and `/readyz` (dependency readiness) probes.
   - Graceful `SIGTERM` shutdown draining in-flight requests and closing pools cleanly; zero sticky-session requirement.
3. **Caching**
   - Read-through / cache-aside layer (e.g., Redis/Valkey) with explicit TTLs, stampede mitigation (mutex/singleflight), and deterministic invalidation or versioned keys on mutation.
4. **Read-Replica Routing**
   - Heavy read/search/reporting queries routed to read replicas; transactional writes and read-after-write critical paths pinned to the primary DB.
5. **Automated / Verified Failover**
   - Multi-AZ/replica topology with automated promotion, idempotent client retries with exponential backoff + jitter, and periodically tested failover drills.
6. **Partitioning / Sharding Readiness**
   - High-volume tables indexed and keyed by tenant or time partition (`tenant_id`, `created_at`), avoiding cross-partition joins and hot-key skew.
7. **Edge / Static CDN Headers**
   - Static hashed assets served with `Cache-Control: public, max-age=31536000, immutable`; dynamic/PII responses with `Cache-Control: no-store`; `ETag` and `br`/`gzip` enabled.
8. **Async Message Queues**
   - Slow, spiky, or third-party-dependent tasks (email, webhooks, exports, billing sync) offloaded to durable queues with idempotency keys and a Dead-Letter Queue (DLQ).
9. **Circuit Breakers**
   - Every external HTTP/RPC dependency wrapped in explicit connect/read timeouts, bounded retries, and a circuit breaker (closed → open → half-open) with degraded fallback behavior.
10. **Rate Limiting**
    - Token-bucket or sliding-window limits enforced per IP, per user/API key, and on sensitive endpoints (auth, invites, refunds, exports), returning `429 Too Many Requests` + `Retry-After`.
11. **Host / Header Hardening**
    - Strict `ALLOWED_HOSTS` / trusted reverse-proxy headers, `Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, explicit CORS allowlists (never `*` with credentials), and server version headers stripped.
