"""
HAPI FHIR Client - Async Python client for HAPI FHIR JPA Server

This module provides an async client for interacting with HAPI FHIR server.
All Phase 3+ clinical routers use this client for FHIR operations.

Architecture:
- Async/await compatible with FastAPI
- Dict-based interface (matches HAPI FHIR JSON directly)
- Lightweight proxy to HAPI FHIR server
- HAPI FHIR handles validation, indexing, and storage

Migration Note:
This client has replaced the deprecated fhir_client_config.py (now deleted).
All backend code now uses HAPIFHIRClient for async FHIR operations.
"""

from urllib.parse import urlsplit

import httpx
import logging
import os
from typing import Dict, Any, Optional, List

logger = logging.getLogger(__name__)

# HAPI FHIR server configuration
HAPI_FHIR_BASE_URL = os.getenv('HAPI_FHIR_URL', 'http://hapi-fhir:8080/fhir')
# Per-request timeout for every HAPI call the backend makes (seconds). Read once
# at import, so it is a restart-tier setting (system.hapi_timeout_seconds).
HAPI_FHIR_TIMEOUT = float(os.getenv('HAPI_FHIR_TIMEOUT', '30'))



class FHIRClientError(Exception):
    """A FHIR operation failed.

    Carries the HTTP status code when the server responded (None for
    connection-level failures) so routers can map errors to proper HTTP
    responses instead of a blanket 500. Subclasses Exception, so existing
    broad handlers are unaffected.
    """

    def __init__(self, message: str, status_code=None):
        super().__init__(message)
        self.status_code = status_code


def _announce_write(
    action: str,
    resource_type: str,
    resource_id: Optional[str],
    resource: Optional[Dict[str, Any]] = None,
    patient_id: Optional[str] = None,
) -> None:
    """Tell connected browsers a backend service just wrote a resource.

    Browser writes are announced by the FHIR proxy; this covers services that
    write through this client, so their changes show up live too. Imported
    lazily and failure-proof: a notification problem never fails a write, and
    scripts that use this client outside the app simply have nobody to tell.
    """
    try:
        from api.websocket.fhir_notifications import notification_service

        notification_service.schedule_write(action, resource_type, resource_id, resource, patient_id)
    except Exception as exc:  # noqa: BLE001
        logger.debug(f"Write announcement skipped: {exc}")


class HAPIFHIRClient:
    """
    Async client for HAPI FHIR JPA Server operations.

    Usage:
        hapi_client = HAPIFHIRClient()

        # Search resources
        bundle = await hapi_client.search("Patient", {"name": "Smith"})

        # Read resource
        patient = await hapi_client.read("Patient", "123")

        # Create resource
        created = await hapi_client.create("Patient", patient_data)

        # Update resource
        updated = await hapi_client.update("Patient", "123", patient_data)

        # Delete resource
        await hapi_client.delete("Patient", "123")
    """

    def __init__(self, base_url: Optional[str] = None):
        """
        Initialize HAPI FHIR client.

        Args:
            base_url: Optional override for HAPI FHIR base URL
        """
        self.base_url = base_url or HAPI_FHIR_BASE_URL
        self.timeout = HAPI_FHIR_TIMEOUT

    async def search(
        self,
        resource_type: str,
        params: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Search for FHIR resources.

        Args:
            resource_type: FHIR resource type (e.g., "Patient", "Observation")
            params: Search parameters as dict (e.g., {"name": "Smith", "status": "active"})

        Returns:
            FHIR Bundle dict with search results

        Example:
            bundle = await client.search("MedicationRequest", {
                "patient": "Patient/123",
                "status": "active"
            })

            for entry in bundle.get("entry", []):
                resource = entry.get("resource", {})
                print(resource.get("id"))
        """
        url = f"{self.base_url}/{resource_type}"

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(url, params=params or {})
                response.raise_for_status()
                return response.json()

        except httpx.HTTPStatusError as e:
            logger.error(f"HAPI FHIR search error for {resource_type}: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR search failed: {e.response.status_code}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")

    async def read(self, resource_type: str, resource_id: str) -> Dict[str, Any]:
        """
        Read a specific FHIR resource by ID.

        Args:
            resource_type: FHIR resource type
            resource_id: Resource identifier

        Returns:
            FHIR resource dict

        Example:
            patient = await client.read("Patient", "123")
            print(patient.get("name"))
        """
        url = f"{self.base_url}/{resource_type}/{resource_id}"

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(url)
                response.raise_for_status()
                return response.json()

        except httpx.HTTPStatusError as e:
            if e.response.status_code == 404:
                logger.warning(f"Resource not found: {resource_type}/{resource_id}")
                raise FHIRClientError(f"{resource_type}/{resource_id} not found", status_code=404)
            logger.error(f"HAPI FHIR read error: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR read failed: {e.response.status_code}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")

    async def create(self, resource_type: str, resource_data: Dict[str, Any]) -> Dict[str, Any]:
        """
        Create a new FHIR resource.

        Args:
            resource_type: FHIR resource type
            resource_data: FHIR resource dict (must include "resourceType")

        Returns:
            Created FHIR resource dict with server-assigned ID

        Example:
            patient = {
                "resourceType": "Patient",
                "name": [{"family": "Smith", "given": ["John"]}]
            }
            created = await client.create("Patient", patient)
            patient_id = created.get("id")
        """
        url = f"{self.base_url}/{resource_type}"

        # Ensure resourceType is set
        if "resourceType" not in resource_data:
            resource_data["resourceType"] = resource_type

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.post(
                    url,
                    json=resource_data,
                    headers={"Content-Type": "application/fhir+json"}
                )
                response.raise_for_status()
                created = response.json()
                _announce_write("created", resource_type, created.get("id"), created)
                return created

        except httpx.HTTPStatusError as e:
            logger.error(f"HAPI FHIR create error for {resource_type}: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR create failed: {e.response.status_code} - {e.response.text}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")

    async def update(
        self,
        resource_type: str,
        resource_id: str,
        resource_data: Dict[str, Any]
    ) -> Dict[str, Any]:
        """
        Update an existing FHIR resource.

        Args:
            resource_type: FHIR resource type
            resource_id: Resource identifier
            resource_data: Updated FHIR resource dict

        Returns:
            Updated FHIR resource dict

        Example:
            patient = await client.read("Patient", "123")
            patient["active"] = True
            updated = await client.update("Patient", "123", patient)
        """
        url = f"{self.base_url}/{resource_type}/{resource_id}"

        # Ensure resourceType and id are set
        if "resourceType" not in resource_data:
            resource_data["resourceType"] = resource_type
        if "id" not in resource_data:
            resource_data["id"] = resource_id

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.put(
                    url,
                    json=resource_data,
                    headers={"Content-Type": "application/fhir+json"}
                )
                response.raise_for_status()
                updated = response.json()
                _announce_write("updated", resource_type, updated.get("id") or resource_id, updated)
                return updated

        except httpx.HTTPStatusError as e:
            logger.error(f"HAPI FHIR update error for {resource_type}/{resource_id}: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR update failed: {e.response.status_code}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")

    async def delete(self, resource_type: str, resource_id: str) -> bool:
        """
        Delete a FHIR resource.

        Args:
            resource_type: FHIR resource type
            resource_id: Resource identifier

        Returns:
            True if deleted successfully

        Example:
            success = await client.delete("Patient", "123")
        """
        url = f"{self.base_url}/{resource_type}/{resource_id}"

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                # Nothing is left after a delete to say whose chart changed,
                # so note the patient first (best-effort).
                patient_id = None
                try:
                    existing = await client.get(url, headers={"Accept": "application/fhir+json"})
                    if existing.status_code == 200:
                        from api.websocket.fhir_notifications import patient_id_of

                        patient_id = patient_id_of(existing.json())
                except Exception:  # noqa: BLE001 — never block the delete itself
                    pass

                response = await client.delete(url)
                response.raise_for_status()
                _announce_write("deleted", resource_type, resource_id, patient_id=patient_id)
                return True

        except httpx.HTTPStatusError as e:
            if e.response.status_code == 404:
                logger.warning(f"Resource not found for deletion: {resource_type}/{resource_id}")
                return False
            logger.error(f"HAPI FHIR delete error: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR delete failed: {e.response.status_code}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")

    async def search_with_includes(
        self,
        resource_type: str,
        params: Optional[Dict[str, Any]] = None,
        include: Optional[List[str]] = None,
        revinclude: Optional[List[str]] = None
    ) -> Dict[str, Any]:
        """
        Search for FHIR resources with _include and _revinclude support.

        This method reduces N+1 query patterns by fetching related resources
        in a single request. HAPI FHIR handles the joins efficiently.

        Args:
            resource_type: FHIR resource type (e.g., "MedicationRequest")
            params: Search parameters as dict (e.g., {"patient": "Patient/123"})
            include: List of _include paths to fetch referenced resources
                Example: ["MedicationRequest:medication", "MedicationRequest:requester"]
            revinclude: List of _revinclude paths to fetch resources referencing results
                Example: ["Provenance:target", "AuditEvent:entity"]

        Returns:
            FHIR Bundle dict with search results and included resources

        Example:
            # Fetch MedicationRequests with their Medication and Practitioner resources
            bundle = await client.search_with_includes(
                "MedicationRequest",
                {"patient": "Patient/123", "status": "active"},
                include=["MedicationRequest:medication", "MedicationRequest:requester"]
            )

            # The bundle will contain both MedicationRequest and included resources
            for entry in bundle.get("entry", []):
                resource = entry.get("resource", {})
                if resource.get("resourceType") == "MedicationRequest":
                    # Process the medication request
                    pass
                elif resource.get("resourceType") == "Medication":
                    # This is an included resource
                    pass

        Educational notes:
            - _include fetches resources that the search results reference
            - _revinclude fetches resources that reference the search results
            - Format: ResourceType:searchParameter (e.g., MedicationRequest:medication)
            - Can use :iterate for chained includes
            - Significantly reduces N+1 query patterns
        """
        url = f"{self.base_url}/{resource_type}"

        # Build search params with includes
        search_params = dict(params) if params else {}

        # Add _include parameters
        if include:
            # httpx handles list params correctly for FHIR
            if len(include) == 1:
                search_params["_include"] = include[0]
            else:
                # Multiple includes need to be passed as multiple params
                search_params["_include"] = include

        # Add _revinclude parameters
        if revinclude:
            if len(revinclude) == 1:
                search_params["_revinclude"] = revinclude[0]
            else:
                search_params["_revinclude"] = revinclude

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(url, params=search_params)
                response.raise_for_status()
                return response.json()

        except httpx.HTTPStatusError as e:
            logger.error(f"HAPI FHIR search_with_includes error for {resource_type}: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR search with includes failed: {e.response.status_code}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")

    def extract_resources_by_type(
        self,
        bundle: Dict[str, Any],
        resource_type: Optional[str] = None
    ) -> Dict[str, List[Dict[str, Any]]]:
        """
        Extract resources from a Bundle, optionally grouped by resource type.

        Useful for processing bundles returned by search_with_includes.

        Args:
            bundle: FHIR Bundle from search operation
            resource_type: Optional filter for specific resource type

        Returns:
            Dict mapping resource type to list of resources

        Example:
            bundle = await client.search_with_includes(...)
            resources_by_type = client.extract_resources_by_type(bundle)

            # Access specific resource types
            medication_requests = resources_by_type.get("MedicationRequest", [])
            medications = resources_by_type.get("Medication", [])
        """
        result: Dict[str, List[Dict[str, Any]]] = {}

        for entry in bundle.get("entry", []):
            resource = entry.get("resource", {})
            res_type = resource.get("resourceType")

            if res_type:
                if resource_type is None or res_type == resource_type:
                    if res_type not in result:
                        result[res_type] = []
                    result[res_type].append(resource)

        return result

    def build_resource_map(
        self,
        bundle: Dict[str, Any],
        resource_types: Optional[List[str]] = None
    ) -> Dict[str, Dict[str, Any]]:
        """
        Build a lookup map of resources by their full reference path.

        Useful for resolving references from search results with includes.

        Args:
            bundle: FHIR Bundle from search operation
            resource_types: Optional list of resource types to include in map

        Returns:
            Dict mapping "ResourceType/id" to resource dict

        Example:
            bundle = await client.search_with_includes(...)
            resource_map = client.build_resource_map(bundle)

            # Resolve a medication reference
            med_ref = med_request.get("medicationReference", {}).get("reference")
            if med_ref and med_ref in resource_map:
                medication = resource_map[med_ref]
        """
        result: Dict[str, Dict[str, Any]] = {}

        for entry in bundle.get("entry", []):
            resource = entry.get("resource", {})
            res_type = resource.get("resourceType")
            res_id = resource.get("id")

            if res_type and res_id:
                if resource_types is None or res_type in resource_types:
                    ref_path = f"{res_type}/{res_id}"
                    result[ref_path] = resource

        return result

    async def operation(
        self,
        operation_path: str,
        params: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Execute a FHIR operation (e.g., $everything, $validate).

        Args:
            operation_path: Operation path (e.g., "Patient/123/$everything")
            params: Optional operation parameters

        Returns:
            Operation result dict

        Example:
            # Get all resources for a patient
            bundle = await client.operation("Patient/123/$everything")
        """
        url = f"{self.base_url}/{operation_path}"

        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(url, params=params or {})
                response.raise_for_status()
                return response.json()

        except httpx.HTTPStatusError as e:
            logger.error(f"HAPI FHIR operation error: {e.response.status_code} - {e.response.text}")
            raise FHIRClientError(f"FHIR operation failed: {e.response.status_code}", status_code=e.response.status_code)
        except httpx.RequestError as e:
            logger.error(f"HAPI FHIR connection error: {e}")
            raise FHIRClientError(f"Failed to connect to FHIR server: {str(e)}")


# Convenience function for dependency injection
def next_page_url(bundle: Dict[str, Any], base_url: str) -> Optional[str]:
    """The URL of a search Bundle's next page, addressed to `base_url`.

    HAPI writes absolute paging links with its advertised public address
    (`hapi.fhir.server_address`). From inside the compose network that address
    can be unreachable, or can round-trip through nginx. A page is just the
    FHIR base plus the link's query string, so keep the query and send it to
    the base URL the caller already talks to. Never follow the link as given.
    """
    link = next(
        (item.get("url") for item in bundle.get("link") or [] if item.get("relation") == "next"),
        None,
    )
    if not link:
        return None
    query = urlsplit(link).query
    return f"{base_url.rstrip('/')}?{query}" if query else None


def get_hapi_client() -> HAPIFHIRClient:
    """
    Get HAPI FHIR client instance for dependency injection.

    Usage in FastAPI:
        @router.get("/endpoint")
        async def endpoint(client: HAPIFHIRClient = Depends(get_hapi_client)):
            resources = await client.search("Patient", {})
    """
    return HAPIFHIRClient()
