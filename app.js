// Connects to the Node/Express backend created for this project.
const API_BASE = "http://localhost:5000/api";
const $ = (id) => document.getElementById(id);

function toast(message) {
  const el = $("toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 3200);
}
async function api(path, options = {}) {
  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
  return data;
}
function bodyFrom(form) {
  const values = Object.fromEntries(new FormData(form).entries());
  if (values.instances !== undefined) values.instances = Number(values.instances);
  if (values.totalInstances !== undefined) values.totalInstances = Number(values.totalInstances);
  return values;
}
function fillTable(id, rows, columns) {
  const target = $(id);
  if (!rows || !rows.length) {
    target.innerHTML = `<tr><td class="empty" colspan="${columns.length}">No records available</td></tr>`;
    return;
  }
  target.innerHTML = rows.map(row => `<tr>${columns.map(key => `<td>${escapeHtml(row[key] ?? "—")}</td>`).join("")}</tr>`).join("");
}
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
async function refreshStatus() {
  try {
    const data = await api("/status");
    $("apiStatus").innerHTML = "<i></i> API connected";
    $("apiStatus").classList.remove("offline");
    $("processCount").textContent = data.processes.length;
    $("resourceCount").textContent = data.resources.length;
    $("allocationCount").textContent = data.allocations.length;
    $("requestCount").textContent = data.pendingRequests.length;
    fillTable("processTable", data.processes, ["id", "created_at"]);
    fillTable("resourceTable", data.resources, ["id", "total_instances"]);
    fillTable("allocationTable", data.allocations, ["process_id", "resource_id", "instances"]);
    fillTable("requestTable", data.pendingRequests, ["process_id", "resource_id", "instances"]);
    $("lastUpdated").textContent = `Updated ${new Date().toLocaleTimeString()}`;
  } catch (error) {
    $("apiStatus").innerHTML = "<i></i> API unavailable";
    $("apiStatus").classList.add("offline");
    toast(`Cannot load backend: ${error.message}`);
  }
}
async function submitForm(formId, endpoint, successMessage) {
  const form = $(formId);
  form.addEventListener("submit", async event => {
    event.preventDefault();
    try {
      const data = await api(endpoint, { method: "POST", body: JSON.stringify(bodyFrom(form)) });
      toast(data.message || successMessage);
      form.reset();
      await refreshStatus();
      if (endpoint === "/request") await runDetection();
    } catch (error) { toast(error.message); }
  });
}
async function runDetection() {
  try {
    const data = await api("/detect");
    const pill = $("deadlockPill");
    if (data.deadlockDetected) {
      pill.textContent = "Deadlock detected";
      pill.className = "pill bad";
      $("detectionResult").className = "result-message bad";
      $("detectionResult").textContent = `A cycle was found in the wait-for graph: ${(data.cycle || []).join(" → ")}.`;
    } else {
      pill.textContent = "No deadlock";
      pill.className = "pill good";
      $("detectionResult").className = "result-message good";
      $("detectionResult").textContent = "No cycle was found in the current wait-for graph. No deadlock is detected.";
    }
    $("graphOutput").textContent = JSON.stringify(data.waitForGraph || {}, null, 2);
    toast(data.deadlockDetected ? "Deadlock cycle detected." : "Detection complete: no cycle found.");
  } catch (error) {
    toast(`Detection failed: ${error.message}`);
  }
}
submitForm("processForm", "/processes", "Process created.");
submitForm("resourceForm", "/resources", "Resource created.");
submitForm("allocateForm", "/allocate", "Resource allocated.");
submitForm("requestForm", "/request", "Resource request submitted.");
submitForm("releaseForm", "/release", "Resource released.");
$("detectBtn").addEventListener("click", runDetection);
$("refreshBtn").addEventListener("click", refreshStatus);
refreshStatus();
