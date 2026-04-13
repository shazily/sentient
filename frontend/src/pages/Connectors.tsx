import { Navigate } from "react-router-dom";

/** Standalone route redirects into Admin → Connectors (single place for connector CRUD). */
export function Connectors() {
  return <Navigate to="/setup?tab=connectors" replace />;
}
