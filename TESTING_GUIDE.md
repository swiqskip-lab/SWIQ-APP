# 🧪 Testing Guide - SWIQ Optimization & Fixes

## Quick Start

### 1. Start Backend
```bash
cd /Users/nitindoyal.design/Desktop/SWIQ/backend
python server.py
```

### 2. Test Health Endpoints
```bash
# Root health check
curl http://localhost:8000/health

# API health check
curl http://localhost:8000/api/health

# System diagnostics
curl http://localhost:8000/diagnostics
```

### 3. Start Frontend
```bash
cd /Users/nitindoyal.design/Desktop/SWIQ/frontend
npm start
```

---

## 📡 API Endpoints

### Health & Diagnostics

**GET /health** - Root health check
```bash
curl http://localhost:8000/health
```
**Response** (200 OK):
```json
{
  "status": "ok",
  "version": "1.0.0"
}
```

**GET /api/health** - API service health
```bash
curl http://localhost:8000/api/health
```
**Response** (200 OK):
```json
{
  "status": "ok",
  "service": "SWIQ API"
}
```

**GET /diagnostics** - System diagnostics
```bash
curl http://localhost:8000/diagnostics
```
**Response** (200 OK):
```json
{
  "status": "ok",
  "backend": "running",
  "database": {
    "connected": true,
    "database": "test_database"
  },
  "endpoints": [
    "auth",
    "services",
    "appointments",
    "websocket"
  ],
  "cors": "enabled"
}
```

---

## 🔐 Authentication Testing

### Email/Password Login

**Endpoint**: `POST /api/auth/login`
```bash
curl -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "email": "staff@example.com",
    "password": "password123"
  }'
```

**Success Response** (200 OK):
```json
{
  "user": {
    "id": "user-123",
    "email": "staff@example.com",
    "role": "staff"
  },
  "token": "jwt-token-here"
}
```

**Error Response** (404 if backend not running):
```json
{
  "detail": "API endpoint not found"
}
```

---

## 📊 Status Update Testing

### Update Service Status

**Endpoint**: `POST /services/{service_id}/status`
```bash
curl -X POST http://localhost:8000/api/services/service-123/status \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer jwt-token-here" \
  -d '{
    "status": "online"
  }'
```

**Success Response** (200 OK):
```json
{
  "service_id": "service-123",
  "status": "online",
  "updated_at": "2024-05-01T12:00:00Z",
  "broadcasted": true
}
```

**WebSocket Message** (broadcast to all clients):
```json
{
  "type": "status_update",
  "data": {
    "service_id": "service-123",
    "status": "online",
    "updated_at": "2024-05-01T12:00:00Z"
  }
}
```

---

## 🧮 Performance Testing

### Test 1: API Call Reduction

**Measure**: Count API calls over 2 minutes

**Before Optimization**:
```
/services - Every 1 second = 120 calls
/bookings - Every 5 seconds = 24 calls
/queue - Every 5 seconds = 24 calls
Total: ~168 calls per 2 minutes
```

**After Optimization**:
```
/services - Every 30 seconds = 4 calls
/bookings - Every 30 seconds = 4 calls
/queue - Every 30 seconds = 4 calls
Total: ~12 calls per 2 minutes
**Reduction: 93%**
```

**How to Test**:
1. Open browser DevTools (F12)
2. Go to Network tab
3. Filter by XHR requests
4. Monitor for 2 minutes
5. Count API calls
6. Compare with baseline

---

### Test 2: Status Update Latency

**Measure**: Time from click to UI update

**Before Optimization**:
- Click status button
- Wait for network request
- Wait for polling to detect change
- Total: 1-5 seconds

**After Optimization**:
- Click status button
- UI updates immediately (pending state)
- WebSocket broadcasts update
- Total: ~100ms for full propagation

**How to Test**:
1. Open staff dashboard
2. Open customer queue in another tab
3. Click status button in staff dashboard
4. Observe customer queue for status change
5. Should see update in <100ms

---

### Test 3: Error Message Clarity

**Test 3a: Backend Not Running**

1. Stop backend server
2. Try to login
3. Should see: "Backend server is not reachable. Make sure backend is running."

**Test 3b: 404 Error**

1. Start backend with missing endpoint
2. Try to login
3. Should see: "(API endpoint not found - check backend server)"

**Test 3c: Network Error**

1. Frontend pointing to wrong BACKEND_URL
2. Try to login
3. Should see: "Cannot reach backend at {BACKEND}. Check backend is running..."

---

## 📱 Testing Scenarios

### Scenario 1: Real-Time Status Sync

**Setup**:
- 2 browsers/devices open
- Browser A: Staff dashboard
- Browser B: Customer queue

**Steps**:
1. In Browser A, click "Online" button
2. In Browser B, observe service status
3. Should update in <100ms without refresh

**Expected**: Status appears immediately in Browser B

---

### Scenario 2: Rapid Status Changes

**Setup**:
- Staff dashboard open

**Steps**:
1. Rapidly click Online → Paused → Offline (3-5 clicks in 2 seconds)
2. Observe backend processing

**Expected**: Debounce prevents race conditions, final state matches UI

---

### Scenario 3: Network Latency

**Setup**:
- Browser DevTools > Network tab
- Throttle to "Slow 3G"

**Steps**:
1. Click status button
2. Observe loading spinner
3. Wait for update
4. Check network tab for single broadcast

**Expected**: Loading spinner shows during update, UI remains responsive

---

### Scenario 4: Login with Invalid Backend

**Setup**:
- BACKEND_URL set to invalid address

**Steps**:
1. Try to login
2. Observe error message

**Expected**: "Cannot reach backend..." message with helpful guidance

---

## 🔍 Debugging Commands

### Check Backend Status
```bash
# Health check
curl http://localhost:8000/health

# Diagnostics
curl http://localhost:8000/diagnostics

# Check specific endpoint
curl http://localhost:8000/api/health
```

### Monitor WebSocket (Browser Console)
```javascript
// In browser console while on staff dashboard
// Look for WebSocket connection
const ws = window.__websocket
if (ws) {
  console.log('WebSocket connected:', ws.readyState)
  ws.onmessage = (e) => console.log('Message:', e.data)
}
```

### Check API Calls (Browser DevTools)
```
1. Open DevTools (F12)
2. Network tab
3. Filter by XHR
4. Monitor API calls
5. Should see reduced frequency (30s+ intervals)
```

---

## ✅ Verification Checklist

### Functionality
- [ ] Backend starts without errors
- [ ] `/health` endpoint returns 200
- [ ] `/diagnostics` endpoint returns system info
- [ ] Login with valid credentials works
- [ ] Status update broadcasts to WebSocket
- [ ] Multiple dashboards sync in real-time

### Performance
- [ ] API calls reduced to <20 per 2 minutes
- [ ] Status update latency <200ms
- [ ] No network errors in console
- [ ] WebSocket connection stable

### Error Handling
- [ ] 404 errors show backend guidance
- [ ] Network errors show helpful messages
- [ ] Auth errors show credential guidance
- [ ] Diagnostics endpoint accessible

### Code Quality
- [ ] No TypeScript errors
- [ ] No console errors
- [ ] No WebSocket errors
- [ ] All imports resolved

---

## 🚨 Troubleshooting

### Issue: 404 Not Found
**Solution**:
1. Check backend is running: `python server.py`
2. Verify endpoint exists: `curl http://localhost:8000/health`
3. Check URL is correct: `http://localhost:8000` (not `localhost:8001`)

### Issue: WebSocket Not Connecting
**Solution**:
1. Check browser console for errors
2. Verify backend WebSocket manager is running
3. Check firewall isn't blocking WebSocket port

### Issue: Status Changes Not Syncing
**Solution**:
1. Open multiple tabs/browsers
2. Verify WebSocket connection in both
3. Check network tab for "status_update" messages
4. Verify polling interval is 30s+ (not 1s)

### Issue: High API Usage Still
**Solution**:
1. Verify polling intervals in code (should be 30s)
2. Check for additional API calls not in main loops
3. Monitor network tab for unexpected requests
4. Verify services load only on dashboard mount

---

## 📈 Performance Benchmarking

### Baseline Metrics (Before)
- Polling frequency: 1-5 seconds
- API calls per minute: ~96
- Average status latency: 2-3 seconds
- Battery drain: High
- Data usage: 5-10 MB/day

### Target Metrics (After)
- Polling frequency: 30 seconds
- API calls per minute: ~6-8
- Average status latency: ~100ms
- Battery drain: Low
- Data usage: 0.5-1 MB/day

### How to Measure

**API Calls**:
```bash
# Monitor for 2 minutes
# Count XHR requests in Network tab
# Expected: ~12-16 total (6-8 per minute)
```

**Latency**:
```bash
# Use Performance tab in DevTools
# Or measure manually with timer
# Expected: <200ms from click to visible update
```

**Battery**:
```bash
# Use device battery monitor
# Compare before/after optimization
# Expected: 75-80% reduction in drain rate
```

---

## 🎯 Success Criteria

✅ All endpoints responding  
✅ Real-time status updates working  
✅ API calls reduced by 90%  
✅ Error messages clear and helpful  
✅ No console errors  
✅ WebSocket stable  
✅ Status latency <200ms  

Once all checks pass, system is ready for production!

---

## 📞 Quick Reference

| Component | Status | Endpoint | Expected |
|-----------|--------|----------|----------|
| Health Check | ✅ | GET /health | 200 OK |
| API Health | ✅ | GET /api/health | 200 OK |
| Diagnostics | ✅ | GET /diagnostics | System info |
| Login | ✅ | POST /api/auth/login | User + token |
| Status Update | ✅ | POST /services/{id}/status | 200 + broadcast |
| WebSocket | ✅ | WS connection | Messages |

---

**Ready to test? Start with: `python server.py` then `npm start`** 🚀

