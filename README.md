# Deadlock Detection and Prevention System - Backend

## Requirements
- Node.js 18+
- PostgreSQL

## Setup
1. Create a PostgreSQL database:
   ```sql
   CREATE DATABASE deadlock_db;
   ```
2. Open this folder in a terminal and run:
   ```bash
   npm install
   ```
3. Set your PostgreSQL password before starting the server.

   Windows PowerShell:
   ```powershell
   $env:DB_PASSWORD="your_actual_postgres_password"
   $env:DB_USER="postgres"
   $env:DB_NAME="deadlock_db"
   npm start
   ```

   macOS/Linux:
   ```bash
   DB_PASSWORD="your_actual_postgres_password" npm start
   ```

4. API runs at `http://localhost:5000`.

## API endpoints
- `GET /api/health` - check backend
- `POST /api/processes` - create process: `{ "id": "P1" }`
- `POST /api/resources` - create resource: `{ "id": "R1", "totalInstances": 1 }`
- `POST /api/allocate` - allocate free instances: `{ "processId": "P1", "resourceId": "R1", "instances": 1 }`
- `POST /api/request` - request resource; cycle-causing requests are rejected
- `POST /api/release` - release allocated instances
- `GET /api/detect` - detect a cycle in the wait-for graph
- `GET /api/status` - view current system state

## Important implementation note
This is an educational project backend. It uses wait-for graph cycle detection and a cycle-avoidance rule to reject requests that would create a cycle. The wait-for graph implementation is most appropriate for single-instance resource types. For multiple-instance resources, a production-grade detector should use the OS matrix-based detection algorithm (Available, Allocation, Request), and a production-grade prevention policy should define a consistent resource ordering or use a safe-state algorithm such as the Banker's algorithm.
