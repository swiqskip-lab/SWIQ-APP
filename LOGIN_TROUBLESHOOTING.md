# SWIQ Login Issues - Troubleshooting Guide

## Problem: 404 Not Found & Google Sign-In Bridge Failed

### Root Causes
1. **Backend server not running** - The most common issue
2. **Incorrect BACKEND_URL** - Frontend pointing to wrong address
3. **Missing API endpoints** - Backend missing `/api/auth/firebase-bridge` or `/api/auth/google/session`
4. **Network connectivity** - Firewall or proxy blocking requests

---

## Solution 1: Start the Backend Server

### Local Development Setup

#### Prerequisites
- Python 3.8+
- MongoDB running (local or remote)
- pip installed

#### Step 1: Navigate to Backend Directory
```bash
cd /Users/nitindoyal.design/Desktop/SWIQ/backend
```

#### Step 2: Install Dependencies
```bash
pip install -r requirements.txt
```

#### Step 3: Configure Environment Variables

Make sure `.env` has valid values:
```bash
cat .env
# Should show:
# MONGO_URL="mongodb://localhost:27017"
# DB_NAME="test_database"
# JWT_SECRET="queuelive-super-secret-key-v1"
```

#### Step 4: Start MongoDB (if local)
```bash
# macOS with Homebrew
brew services start mongodb-community

# Or run in Docker
docker run -d -p 27017:27017 --name mongodb mongo
```

#### Step 5: Start the Backend Server
```bash
python server.py
# Or with uvicorn directly:
uvicorn server:app --reload --host 0.0.0.0 --port 8000
```

You should see:
```
INFO:     Started server process [XXXX]
INFO:     Uvicorn running on http://0.0.0.0:8000
```

#### Step 6: Test Backend Health
```bash
curl http://localhost:8000/health
# Should return: {"status":"ok","version":"1.0.0"}

curl http://localhost:8000/api/health
# Should return: {"status":"ok","service":"SWIQ API"}
```

---

## Solution 2: Configure Frontend Backend URL

### Local Development

#### Update Frontend .env
```bash
nano /Users/nitindoyal.design/Desktop/SWIQ/frontend/.env
```

Change `EXPO_PUBLIC_BACKEND_URL` to match your backend server:

**For local development:**
```env
# macOS/Linux
EXPO_PUBLIC_BACKEND_URL=http://localhost:8000

# or if on same machine
EXPO_PUBLIC_BACKEND_URL=http://127.0.0.1:8000
```

**For network access (from another machine):**
```env
# Replace YOUR_COMPUTER_IP with actual IP
EXPO_PUBLIC_BACKEND_URL=http://YOUR_COMPUTER_IP:8000
```

**Get your machine's IP:**
```bash
ifconfig | grep "inet " | grep -v 127.0.0.1
# Look for something like: inet 192.168.x.x
```

#### Verify in Frontend Code
The frontend should use the BACKEND_URL automatically:
```typescript
// auth.tsx
const BACKEND = process.env.EXPO_PUBLIC_BACKEND_URL as string;

// All API calls use this URL
fetch(`${BACKEND}/api/auth/login`, ...)
```

---

## Solution 3: Verify API Endpoints Exist

### Check Backend Has Required Endpoints

The backend should have these endpoints:

**1. Login endpoint:**
```bash
curl -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"test123"}'
```

Should return (or error with 401 if creds wrong):
```json
{"access_token":"...", "user": {...}}
```

**2. Firebase bridge endpoint:**
```bash
curl -X POST http://localhost:8000/api/auth/firebase-bridge \
  -H "Content-Type: application/json" \
  -d '{"id_token":"dummy", "name":"Test", "auth_provider":"google.com"}'
```

Should return 401 or valid token (not 404)

**3. Google session endpoint:**
```bash
curl -X POST http://localhost:8000/api/auth/google/session \
  -H "Content-Type: application/json" \
  -d '{"session_id":"dummy"}'
```

Should return 401 or valid token (not 404)

---

## Solution 4: Fix Network Connectivity Issues

### Test Network Reachability

#### From Frontend Machine
```bash
# Test if backend is reachable
curl http://localhost:8000/health

# If not local, test remote server
curl https://wait-status-live.preview.emergentagent.com/health
```

#### Check Firewall
```bash
# macOS - check if port 8000 is open
lsof -i :8000

# Should show something like:
# COMMAND   PID    USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
# python  12345 youruser    8u  IPv4 0x...            0t0  TCP *:8000 (LISTEN)
```

#### For Remote Deployment
If using `https://wait-status-live.preview.emergentagent.com`:
1. Make sure backend is deployed there
2. Check domain is pointing to correct server
3. Verify SSL certificate is valid
4. Check CORS headers are set (they are in server.py)

---

## Solution 5: Enable Better Error Messages

### Improved Error Handling (Already Applied)

The login screen now shows more helpful errors:

**Old error:**
```
Google sign-in bridge failed.
```

**New error:**
```
Google sign-in bridge failed. (API endpoint not found - check backend server)
```

This tells you immediately:
- ✅ 404 error = Backend not running or endpoint missing
- ✅ 401/403 = Auth issue (wrong credentials)
- ✅ Network error = Can't reach backend

---

## Debugging Workflow

### Step 1: Check Backend Running
```bash
curl http://localhost:8000/health
# If fails: Start backend (see Solution 1)
```

### Step 2: Check Backend URL in Frontend
```bash
# In browser console (web) or Expo CLI logs
console.log(BACKEND)  // Should show your backend URL
```

### Step 3: Test Login Endpoint
```bash
# Create a test user first
curl -X POST http://localhost:8000/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "email": "test@example.com",
    "password": "test123",
    "name": "Test User",
    "role": "customer"
  }'

# Then test login
curl -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "email": "test@example.com",
    "password": "test123"
  }'
```

### Step 4: Check Frontend Error Messages
Look for errors like:
- "Backend server is not reachable" → Start backend server
- "API endpoint not found" → Backend not running
- "Can't reach the server" → Network issue
- "Email or password incorrect" → Auth issue

### Step 5: View Backend Logs
```bash
# In terminal where backend is running
# Look for error messages like:

ERROR: 404 Not Found
ERROR: POST /api/auth/firebase-bridge route not found
WARNING: Database connection failed
```

---

## Common Error Messages & Solutions

| Error | Cause | Solution |
|-------|-------|----------|
| 404 Not Found | Endpoint missing or backend not running | Start backend server |
| 500 Internal Error | Database error or bug | Check backend logs |
| 401 Unauthorized | Invalid credentials | Check email/password |
| 403 Forbidden | No permission | Check user role |
| Network failed to fetch | Can't reach backend | Check URL & firewall |
| Backend server is not reachable | API endpoint returns 404 | Start backend on correct port |

---

## Checklist for Login to Work

- [ ] Backend server running (`python server.py`)
- [ ] MongoDB running and accessible
- [ ] Frontend BACKEND_URL points to running backend
- [ ] `/api/health` endpoint returns 200
- [ ] `/api/auth/login` endpoint returns 200 (or 401 for wrong creds)
- [ ] `/api/auth/firebase-bridge` endpoint exists (returns 401 or 200, NOT 404)
- [ ] `/api/auth/google/session` endpoint exists (returns 401 or 200, NOT 404)
- [ ] No firewall blocking connections
- [ ] No CORS errors in browser console
- [ ] User account created in database

---

## Quick Start Commands

```bash
# Terminal 1: Start MongoDB
docker run -d -p 27017:27017 --name swiq-mongo mongo

# Terminal 2: Start Backend
cd ~/Desktop/SWIQ/backend
python server.py

# Terminal 3: Start Frontend (Expo)
cd ~/Desktop/SWIQ/frontend
npm start  # or yarn start

# Test backend health
curl http://localhost:8000/health

# Test login
curl -X POST http://localhost:8000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"test123"}'
```

---

## Production Deployment

### For Remote Backend (e.g., AWS, Heroku, Vercel)

1. **Deploy backend to server**
   - Ensure MongoDB is accessible
   - Set environment variables (JWT_SECRET, MONGO_URL, DB_NAME)
   - Start server on production port

2. **Update Frontend URL**
   - Change `EXPO_PUBLIC_BACKEND_URL` to production server URL
   - Rebuild and deploy frontend

3. **Enable CORS** (Already configured)
   ```python
   # server.py has this configured
   app.add_middleware(
       CORSMiddleware,
       allow_origins=["*"],  # Change to specific domains in production
       allow_methods=["*"],
       allow_headers=["*"],
   )
   ```

---

## Getting Help

If issues persist:

1. **Check logs**
   - Backend logs: Terminal where server is running
   - Frontend logs: Browser console (web) or Expo CLI output
   
2. **Enable debug mode**
   ```bash
   # Backend
   export DEBUG=True
   python server.py
   
   # Frontend (browser console)
   console.log('BACKEND URL:', BACKEND)
   ```

3. **Test endpoints directly**
   ```bash
   # Use curl, Postman, or Thunder Client to test:
   GET /health
   POST /api/auth/login
   POST /api/auth/firebase-bridge
   POST /api/auth/google/session
   ```

4. **Verify database**
   ```bash
   # Connect to MongoDB
   mongo  # or mongosh
   use test_database
   db.users.find()
   ```
