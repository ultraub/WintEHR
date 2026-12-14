"""
CDS Studio Service Layer

Business logic for CDS Management Studio operations.
"""

import json
import logging
import uuid
from typing import Optional, Dict, Any, List
from datetime import datetime
import asyncpg

from api.external_services.registration import insert_cds_hook_service_records

from .models import (
    ServiceListResponse,
    ServiceListItem,
    ServiceConfiguration,
    ServiceMetadata,
    ConfigurationView,
    ServiceBreakdown,

    CreateExternalServiceRequest,
    TestServiceRequest,
    TestServiceResponse,
    ServiceMetrics,
    VersionHistoryResponse,
    ServiceVersion,
    RollbackRequest,
    ServiceOrigin,
    ServiceStatus,
)
from api.cds_hooks.models import HookType  # Canonical source
from services.hapi_fhir_client import HAPIFHIRClient

logger = logging.getLogger(__name__)


class CDSStudioService:
    """Service for CDS Studio operations"""

    def __init__(self, db=None):
        self.hapi_client = HAPIFHIRClient()
        self.db = db

    # ========================================================================
    # Service Registry
    # ========================================================================

    async def list_services(
        self,
        hook_type: Optional[HookType] = None,
        origin: Optional[ServiceOrigin] = None,
        status: Optional[ServiceStatus] = None,
        search: Optional[str] = None
    ) -> ServiceListResponse:
        """
        Get list of all CDS services with optional filtering.

        Hybrid approach:
        1. Built-in services from ServiceRegistry (Python implementations)
        2. External/custom services from HAPI FHIR PlanDefinitions
        """
        services = []
        seen_service_ids = set()

        try:
            # 1. Get built-in services from ServiceRegistry
            if origin is None or origin == ServiceOrigin.BUILT_IN:
                try:
                    from api.cds_hooks.registry import get_registry
                    registry = get_registry()
                    registry_services = registry.list_services(enabled_only=True)

                    for svc in registry_services:
                        service_id = svc.service_id
                        service_hook_type = HookType(svc.hook_type.value)

                        # Apply filters
                        if hook_type and service_hook_type != hook_type:
                            continue
                        if search and search.lower() not in svc.title.lower() and search.lower() not in service_id.lower():
                            continue

                        # Get metrics from database (if available)
                        metrics = await self._get_service_metrics_summary(service_id)

                        # Generate stable integer ID from service_id
                        list_item_id = abs(hash(service_id)) % 100000

                        services.append(ServiceListItem(
                            id=list_item_id,
                            service_id=service_id,
                            title=svc.title,
                            hook_type=service_hook_type,
                            origin=ServiceOrigin.BUILT_IN,
                            status=ServiceStatus.ACTIVE,
                            version="1.0.0",
                            last_executed=metrics.get("last_executed"),
                            execution_count_24h=metrics.get("count_24h", 0),
                            success_rate=metrics.get("success_rate", 0.0)
                        ))
                        seen_service_ids.add(service_id)

                    logger.info(f"CDS Studio: Found {len(registry_services)} built-in services from ServiceRegistry")
                except Exception as e:
                    logger.warning(f"Failed to get services from ServiceRegistry: {e}")

            # 2. Get external/custom services from HAPI FHIR PlanDefinitions
            try:
                params = {
                    "status": "active,draft",
                    "_count": "100"
                }
                bundle = await self.hapi_client.search("PlanDefinition", params)

                for entry in bundle.get("entry", []):
                    resource = entry.get("resource", {})

                    # Extract extensions
                    extensions = {
                        ext["url"].split("/")[-1]: ext.get(f"value{ext['url'].split('value')[-1] if 'value' in ext['url'] else 'String'}", ext.get("valueString", ext.get("valueCode", ext.get("valueInteger"))))
                        for ext in resource.get("extension", [])
                    }

                    service_origin = ServiceOrigin(extensions.get("service-origin", "built-in"))
                    service_hook_type = HookType(extensions.get("hook-type", "patient-view"))
                    service_id = extensions.get("hook-service-id", resource.get("id"))

                    # Skip if already added from ServiceRegistry
                    if service_id in seen_service_ids:
                        continue

                    # Apply filters
                    if hook_type and service_hook_type != hook_type:
                        continue
                    if origin and service_origin != origin:
                        continue
                    if search and search.lower() not in resource.get("title", "").lower() and search.lower() not in service_id.lower():
                        continue

                    # Get metrics from database (if available)
                    metrics = await self._get_service_metrics_summary(service_id)

                    # Generate stable integer ID from service_id
                    list_item_id = abs(hash(service_id)) % 100000

                    services.append(ServiceListItem(
                        id=list_item_id,
                        service_id=service_id,
                        title=resource.get("title", service_id),
                        hook_type=service_hook_type,
                        origin=service_origin,
                        status=ServiceStatus(resource.get("status", "active")),
                        version=extensions.get("version") or resource.get("version") or "1.0.0",
                        last_executed=metrics.get("last_executed"),
                        execution_count_24h=metrics.get("count_24h", 0),
                        success_rate=metrics.get("success_rate", 0.0)
                    ))
                    seen_service_ids.add(service_id)

            except Exception as e:
                logger.warning(f"Failed to get services from HAPI FHIR: {e}")

            return ServiceListResponse(
                services=services,
                total=len(services),
                filters_applied={
                    "hook_type": hook_type,
                    "origin": origin,
                    "status": status,
                    "search": search
                }
            )

        except Exception as e:
            logger.error(f"Failed to list services: {e}")
            raise

    async def get_service_configuration(self, service_id: str) -> Optional[ServiceConfiguration]:
        """
        Get complete configuration for a service.

        Checks both ServiceRegistry (built-in) and HAPI FHIR (external).
        """
        try:
            # 1. First check ServiceRegistry for built-in services
            try:
                from api.cds_hooks.registry import get_registry
                registry = get_registry()
                registered_service = registry.get(service_id)

                if registered_service:
                    # Build configuration from registered service
                    metadata = ServiceMetadata(
                        service_id=service_id,
                        title=registered_service.title,
                        description=registered_service.description,
                        hook_type=HookType(registered_service.hook_type.value),
                        origin=ServiceOrigin.BUILT_IN,
                        status=ServiceStatus.ACTIVE,
                        version="1.0.0"
                    )

                    # Get prefetch template from service
                    prefetch_template = registered_service.prefetch_templates

                    # Build a synthetic PlanDefinition for display purposes
                    plan_def = self._build_plan_definition(
                        service_id=service_id,
                        title=registered_service.title,
                        description=registered_service.description,
                        hook_type=HookType(registered_service.hook_type.value),
                        prefetch_template=prefetch_template,
                        service_origin="built-in",
                        python_class_path=f"{registered_service.__class__.__module__}.{registered_service.__class__.__name__}"
                    )

                    return ServiceConfiguration(
                        metadata=metadata,
                        prefetch_template=prefetch_template,
                        python_class_path=f"{registered_service.__class__.__module__}.{registered_service.__class__.__name__}",
                        source_code=None,
                        plan_definition_id=service_id,
                        plan_definition=plan_def
                    )
            except Exception as e:
                logger.debug(f"Service {service_id} not found in ServiceRegistry: {e}")

            # 2. Fall back to HAPI FHIR PlanDefinition
            plan_def = await self._get_plan_definition(service_id)
            if not plan_def:
                return None

            # Extract metadata
            extensions = self._extract_extensions(plan_def)
            metadata = ServiceMetadata(
                service_id=service_id,
                title=plan_def.get("title", service_id),
                description=plan_def.get("description"),
                hook_type=HookType(extensions.get("hook-type", "patient-view")),
                origin=ServiceOrigin(extensions.get("service-origin", "built-in")),
                status=ServiceStatus(plan_def.get("status", "active")),
                version=extensions.get("version") or plan_def.get("version") or "1.0.0"
            )


            # Get prefetch template
            prefetch_str = extensions.get("prefetch-template")
            prefetch_template = json.loads(prefetch_str) if prefetch_str else None

            # Built-in services are registry classes in the repo; the Studio
            # never stores their source (the Code Builder that did was removed
            # because nothing could import what it saved).
            python_class_path = extensions.get("python-class")

            return ServiceConfiguration(
                metadata=metadata,
                prefetch_template=prefetch_template,
                python_class_path=python_class_path,
                source_code=None,

                plan_definition_id=plan_def.get("id"),
                plan_definition=plan_def
            )

        except Exception as e:
            logger.error(f"Failed to get service configuration for {service_id}: {e}")
            raise

    async def get_configuration_breakdown(self, service_id: str) -> Optional[ConfigurationView]:
        """
        Get configuration view with JSON + human-readable breakdown.

        Checks both ServiceRegistry (built-in) and HAPI FHIR (external).
        """
        try:
            plan_def = None
            service_origin = "built-in"
            hook_type = "patient-view"
            python_class_path = None

            # 1. First check ServiceRegistry for built-in services
            try:
                from api.cds_hooks.registry import get_registry
                registry = get_registry()
                registered_service = registry.get(service_id)

                if registered_service:
                    service_origin = "built-in"
                    hook_type = registered_service.hook_type.value
                    python_class_path = f"{registered_service.__class__.__module__}.{registered_service.__class__.__name__}"

                    # Build a synthetic PlanDefinition for display purposes
                    plan_def = self._build_plan_definition(
                        service_id=service_id,
                        title=registered_service.title,
                        description=registered_service.description,
                        hook_type=HookType(hook_type),
                        prefetch_template=registered_service.prefetch_templates,
                        service_origin="built-in",
                        python_class_path=python_class_path
                    )
            except Exception as e:
                logger.debug(f"Service {service_id} not found in ServiceRegistry: {e}")

            # 2. Fall back to HAPI FHIR PlanDefinition
            if not plan_def:
                plan_def = await self._get_plan_definition(service_id)
                if not plan_def:
                    return None

                extensions = self._extract_extensions(plan_def)
                service_origin = extensions.get("service-origin", "built-in")
                hook_type = extensions.get("hook-type", "patient-view")
                python_class_path = extensions.get("python-class")

            # Build breakdown
            extensions_dict = {"python-class": python_class_path} if python_class_path else {}
            # CQL-backed services carry a Library reference; the visual
            # condition tree does not. That is how the runtime tells the two
            # visual-builder providers apart, so the breakdown does the same.
            if plan_def.get("library"):
                extensions_dict["library"] = plan_def["library"][0] if isinstance(plan_def["library"], list) else plan_def["library"]

            prefetch_str = None
            if plan_def:
                for ext in plan_def.get("extension", []):
                    if ext.get("url", "").endswith("prefetch-template"):
                        prefetch_str = ext.get("valueString")
                        break

            breakdown = ServiceBreakdown(
                service_origin=service_origin,
                service_origin_explanation=self._get_origin_explanation(service_origin),
                hook_type=hook_type,
                hook_type_description=self._get_hook_description(hook_type),
                execution_method=self._get_execution_method(service_origin, extensions_dict),

                execution_details=self._get_execution_details(service_origin, extensions_dict),
                prefetch_summary=self._get_prefetch_summary(prefetch_str),
                extensions=[
                    {
                        "url": ext["url"],
                        "value": ext.get("valueString") or ext.get("valueCode") or ext.get("valueInteger"),
                        "description": self._get_extension_description(ext["url"])
                    }
                    for ext in plan_def.get("extension", [])
                ]
            )

            return ConfigurationView(
                plan_definition_json=plan_def,
                breakdown=breakdown
            )

        except Exception as e:
            logger.error(f"Failed to get configuration breakdown for {service_id}: {e}")
            raise

    # ========================================================================
    # Service Creation
    # ========================================================================

    async def create_external_service(self, request: CreateExternalServiceRequest) -> Dict[str, Any]:
        """
        Register an external CDS service.

        Creates:
        1. Database record in external_services.services (for execution)
        2. PlanDefinition in HAPI FHIR (for discovery and metadata)
        """
        try:
            # Validate service ID uniqueness
            existing = await self._get_plan_definition(request.service_id)
            if existing:
                raise ValueError(f"Service {request.service_id} already exists")

            # Both external_services rows via the shared helper
            external_service_uuid, _ = await insert_cds_hook_service_records(
                self.db,
                name=request.title,
                base_url=request.base_url,
                hook_type=request.hook_type.value,
                hook_service_id=request.service_id,  # This is "patient-greeting"
                description=request.description,
                prefetch_template=request.prefetch_template,
                has_credentials=bool(request.credential_id),
            )

            # Create PlanDefinition with external origin and link to database record
            plan_def = self._build_plan_definition(
                service_id=request.service_id,
                title=request.title,
                description=request.description,
                hook_type=request.hook_type,
                prefetch_template=request.prefetch_template,
                service_origin="external",
                base_url=request.base_url,
                credential_id=request.credential_id,
                external_service_id=external_service_uuid  # Link to database record
            )

            # Save to HAPI FHIR
            created_plan_def = await self.hapi_client.create("PlanDefinition", plan_def)

            await self.db.commit()

            return {
                "service_id": request.service_id,
                "plan_definition_id": created_plan_def.get("id"),
                "external_service_id": external_service_uuid
            }

        except Exception as e:
            await self.db.rollback()
            logger.error(f"Failed to create external service: {e}")
            raise

    # ========================================================================
    # Service Testing
    # ========================================================================

    async def test_service(self, service_id: str, request: TestServiceRequest, db) -> TestServiceResponse:
        """
        Test a CDS service in sandbox mode.

        Args:
            service_id: The CDS service ID to test
            request: Test request with patient context
            db: Database session for CDS hooks execution
        """
        import time
        from api.cds_hooks.models import CDSHookRequest

        try:
            # Get service configuration
            config = await self.get_service_configuration(service_id)
            if not config:
                raise ValueError(f"Service {service_id} not found")

            # Build hook context
            context = {
                "patientId": request.patient_id,
                "userId": request.user_id or "Practitioner/test",
                "encounterId": request.encounter_id
            }
            if request.context_override:
                context.update(request.context_override)

            # Build hook request
            hook_request = CDSHookRequest(
                hook=config.metadata.hook_type.value,
                hookInstance=str(uuid.uuid4()),  # Generate valid UUID
                context=context,
                prefetch=request.prefetch_override
            )

            # Execute service (using existing CDS hooks infrastructure)
            from api.cds_hooks.service import CDSHooksService

            start_time = time.time()
            logs = []
            errors = []

            try:
                response = await CDSHooksService(db=db).execute_service(
                    service_id=service_id, request=hook_request
                )
                execution_time_ms = int((time.time() - start_time) * 1000)

                # Convert Pydantic model to dict if necessary
                if hasattr(response, 'dict'):
                    response_dict = response.dict()
                    cards = response_dict.get("cards", [])
                elif hasattr(response, 'cards'):
                    cards = response.cards if response.cards else []
                else:
                    cards = response.get("cards", []) if isinstance(response, dict) else []

                return TestServiceResponse(
                    success=True,
                    execution_time_ms=execution_time_ms,
                    cards=cards,
                    prefetch_data=hook_request.prefetch,
                    logs=logs,
                    errors=errors
                )

            except Exception as e:
                execution_time_ms = int((time.time() - start_time) * 1000)
                errors.append(str(e))

                return TestServiceResponse(
                    success=False,
                    execution_time_ms=execution_time_ms,
                    cards=[],
                    prefetch_data=hook_request.prefetch,
                    logs=logs,
                    errors=errors
                )

        except Exception as e:
            logger.error(f"Failed to test service {service_id}: {e}")
            raise

    # ========================================================================
    # Helper Methods
    # ========================================================================

    async def _get_plan_definition(self, service_id: str) -> Optional[Dict[str, Any]]:
        """
        Get PlanDefinition from HAPI FHIR by service ID

        Searches in two steps:
        1. First try by _id (works for built-in services with matching IDs)
        2. Fallback to searching by hook-service-id extension (works for external services)
        """
        try:
            # First attempt: Search by resource ID (built-in services)
            bundle = await self.hapi_client.search("PlanDefinition", {"_id": service_id})
            if bundle.get("total", 0) > 0:
                return bundle["entry"][0]["resource"]

            # Second attempt: Search all PlanDefinitions and filter by extension
            # This handles external services where HAPI FHIR assigned auto-generated ID
            all_bundle = await self.hapi_client.search("PlanDefinition", {"status": "active"})

            if all_bundle.get("total", 0) > 0:
                for entry in all_bundle.get("entry", []):
                    resource = entry.get("resource", {})
                    # Check extensions for hook-service-id
                    for ext in resource.get("extension", []):
                        if ext.get("url") == "http://wintehr.local/fhir/StructureDefinition/hook-service-id":
                            if ext.get("valueString") == service_id:
                                return resource

            return None
        except Exception as e:
            logger.error(f"Error getting PlanDefinition for service_id {service_id}: {e}")
            return None

    def _extract_extensions(self, plan_def: Dict[str, Any]) -> Dict[str, Any]:
        """Extract extensions from PlanDefinition into a dict"""
        extensions = {}
        for ext in plan_def.get("extension", []):
            key = ext["url"].split("/")[-1]
            value = (
                ext.get("valueString") or
                ext.get("valueCode") or
                ext.get("valueInteger") or
                ext.get("valueBoolean")
            )
            extensions[key] = value
        return extensions

    def _build_plan_definition(
        self,
        service_id: str,
        title: str,
        description: Optional[str],
        hook_type: HookType,
        prefetch_template: Optional[Dict[str, str]],
        service_origin: str,
        **kwargs
    ) -> Dict[str, Any]:
        """Build a PlanDefinition resource"""
        plan_def = {
            "resourceType": "PlanDefinition",
            "id": service_id,
            "status": "active",
            "title": title,
            "description": description or "",
            "extension": [
                {
                    "url": "http://wintehr.local/fhir/StructureDefinition/service-origin",
                    "valueString": service_origin
                },
                {
                    "url": "http://wintehr.local/fhir/StructureDefinition/hook-type",
                    "valueCode": hook_type.value
                },
                {
                    "url": "http://wintehr.local/fhir/StructureDefinition/hook-service-id",
                    "valueString": service_id
                }
            ]
        }

        # Add prefetch template
        if prefetch_template:
            plan_def["extension"].append({
                "url": "http://wintehr.local/fhir/StructureDefinition/prefetch-template",
                "valueString": json.dumps(prefetch_template)
            })

        # Add origin-specific extensions
        if service_origin == "built-in" and kwargs.get("python_class_path"):
            plan_def["extension"].append({
                "url": "http://wintehr.local/fhir/StructureDefinition/python-class",
                "valueString": kwargs["python_class_path"]
            })

        if service_origin == "external":
            if kwargs.get("base_url"):
                plan_def["extension"].append({
                    "url": "http://wintehr.local/fhir/StructureDefinition/external-url",
                    "valueString": kwargs["base_url"]
                })
            if kwargs.get("credential_id"):
                plan_def["extension"].append({
                    "url": "http://wintehr.local/fhir/StructureDefinition/credential-id",
                    "valueInteger": kwargs["credential_id"]
                })
            if kwargs.get("external_service_id"):
                # Link to external_services.services database record
                plan_def["extension"].append({
                    "url": "http://wintehr.local/fhir/StructureDefinition/external-service-id",
                    "valueString": kwargs["external_service_id"]
                })

        return plan_def

    async def _get_service_metrics_summary(self, service_id: str) -> Dict[str, Any]:
        """Get summary metrics from the visual builder execution_logs table.

        ``success_rate`` is a percentage (0–100), which is what every Studio
        screen renders; it used to be a 0–1 fraction, so a perfect service
        showed as "1.0%".
        """
        if not self.db:
            return {"last_executed": None, "count_24h": 0, "success_rate": 0.0}
        try:
            from sqlalchemy import text as sa_text
            result = await self.db.execute(sa_text(
                """SELECT
                       MAX(executed_at) AS last_executed,
                       COUNT(*) FILTER (WHERE executed_at > NOW() - INTERVAL '24 hours') AS count_24h,
                       CASE WHEN COUNT(*) > 0
                            THEN ROUND(100.0 * COUNT(*) FILTER (WHERE success = true)::numeric / COUNT(*)::numeric, 1)
                            ELSE 0.0
                       END AS success_rate
                   FROM cds_visual_builder.execution_logs
                   WHERE service_id = :sid"""
            ), {"sid": service_id})
            row = result.fetchone()
            if row:
                return {
                    "last_executed": row[0].isoformat() if row[0] else None,
                    "count_24h": row[1] or 0,
                    "success_rate": float(row[2]) if row[2] else 0.0
                }
        except Exception as e:
            logger.error(f"Error getting metrics for {service_id}: {e}")
        return {"last_executed": None, "count_24h": 0, "success_rate": 0.0}

    def _get_origin_explanation(self, origin: str) -> str:
        """Get human-readable explanation of service origin"""
        explanations = {
            "built-in": "This service runs within WintEHR using Python code. Executes via LocalServiceProvider.",
            "external": "This service is hosted externally and called via HTTP. Executes via RemoteServiceProvider.",
            "visual-builder": "This service was authored in CDS Studio. Its logic lives in the "
                              "cds_visual_builder schema (visual rule) or in a FHIR Library (CQL rule).",
            "custom": "This is a custom service created in CDS Studio."
        }
        return explanations.get(origin, "Unknown service origin")


    def _get_hook_description(self, hook_type: str) -> str:
        """Get description of hook type"""
        descriptions = {
            "patient-view": "Fires when a clinician opens a patient's chart",
            "medication-prescribe": "Fires when a clinician prescribes a medication",
            "order-select": "Fires when a clinician selects an order",
            "order-sign": "Fires when a clinician signs an order",
            "encounter-start": "Fires when an encounter begins",
            "encounter-discharge": "Fires when a patient is being discharged",
            "report-create": "Fires when a provider starts a new diagnostic report (draft hook)",
            "report-view": "Fires when a provider opens an existing diagnostic report (draft hook)",
            "report-assist": "Fires when a provider asks for help with a diagnostic report (draft hook)",
            "report-review": "Fires before a diagnostic report is signed or amended (draft hook)",
            "report-sign": "Fires after a diagnostic report is signed or amended (draft hook)"
        }
        return descriptions.get(hook_type, "Unknown hook type")

    def _get_execution_method(self, origin: str, extensions: Optional[Dict[str, Any]] = None) -> str:
        """Get execution method description"""
        if origin == "built-in":
            return "LocalServiceProvider"
        elif origin == "external":
            return "RemoteServiceProvider"
        elif origin == "visual-builder":
            if (extensions or {}).get("library"):
                return "CQLBackedServiceProvider (HAPI PlanDefinition/$apply)"
            return "Not runnable (retired condition tree; re-save as a rule in CDS Studio)"
        return "Unknown"

    def _get_execution_details(self, origin: str, extensions: Dict[str, Any]) -> str:
        """Get detailed execution information"""
        if origin == "built-in":
            python_class = extensions.get("python-class", "Not specified")
            return f"Python class: {python_class}"
        elif origin == "external":
            base_url = extensions.get("external-url", "Not specified")
            return f"External URL: {base_url}"
        elif origin == "visual-builder":
            library = extensions.get("library")
            if library:
                return f"CQL Library: {library}"
            return "Condition tree evaluated per hook call; no FHIR Library"
        return "No execution details available"


    def _get_prefetch_summary(self, prefetch_str: Optional[str]) -> Optional[str]:
        """Get summary of prefetch template"""
        if not prefetch_str:
            return None
        try:
            prefetch = json.loads(prefetch_str)
            return f"{len(prefetch)} prefetch queries defined: {', '.join(prefetch.keys())}"
        except (json.JSONDecodeError, ValueError):
            return "Invalid prefetch template"

    def _get_extension_description(self, url: str) -> str:
        """Get description of FHIR extension"""
        descriptions = {
            "service-origin": "Source of the service (built-in, external, custom)",
            "hook-type": "CDS Hooks hook type that triggers this service",
            "hook-service-id": "Unique identifier for the service",
            "python-class": "Python class path for built-in service execution",
            "external-url": "Base URL for external service HTTP calls",
            "credential-id": "ID of credentials used for authentication",
            "prefetch-template": "FHIR queries to pre-fetch data before service execution",
            "prefetch-templates": "FHIR queries to pre-fetch data before service execution",
            "visual-service-id": "Row id in cds_visual_builder.service_configs (the Studio's own record)",
            "version": "Deployed version (matches the Library version for CQL services)"
        }

        key = url.split("/")[-1]
        return descriptions.get(key, "Custom extension")

    async def get_service_metrics(self, service_id: str) -> Optional[ServiceMetrics]:
        """Get detailed metrics from execution_logs table"""
        if not self.db:
            return None
        try:
            from sqlalchemy import text as sa_text
            result = await self.db.execute(sa_text(
                """SELECT
                       COUNT(*) AS total_executions,
                       COUNT(*) FILTER (WHERE executed_at > NOW() - INTERVAL '24 hours') AS executions_24h,
                       CASE WHEN COUNT(*) > 0
                            THEN ROUND(100.0 * COUNT(*) FILTER (WHERE success = true)::numeric / COUNT(*)::numeric, 1)
                            ELSE 0.0
                       END AS success_rate,
                       COALESCE(AVG(execution_time_ms), 0)::integer AS avg_response_time_ms,
                       COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY execution_time_ms), 0)::integer AS p95_response_time_ms,
                       COALESCE(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY execution_time_ms), 0)::integer AS p99_response_time_ms,
                       COALESCE(SUM(cards_returned), 0) AS cards_shown
                   FROM cds_visual_builder.execution_logs
                   WHERE service_id = :sid"""
            ), {"sid": service_id})
            row = result.fetchone()
            if row:
                return ServiceMetrics(
                    service_id=service_id,
                    total_executions=row[0] or 0,
                    executions_24h=row[1] or 0,
                    success_rate=float(row[2]) if row[2] else 0.0,
                    avg_response_time_ms=row[3] or 0,
                    p95_response_time_ms=row[4] or 0,
                    p99_response_time_ms=row[5] or 0,
                    cards_shown=row[6] or 0,
                )
        except Exception as e:
            logger.error(f"Error getting detailed metrics for {service_id}: {e}")
        return None

    async def get_system_metrics(self, time_range: str = "24h") -> Dict[str, Any]:
        """Get aggregated metrics across all active CDS services for dashboard display."""
        if not self.db:
            return {"services": {}, "summary": {"total_services": 0, "total_executions": 0}}

        try:
            from sqlalchemy import text as sa_text

            # Parse time range to interval
            interval_map = {"1h": "1 hour", "24h": "24 hours", "7d": "7 days", "30d": "30 days"}
            interval = interval_map.get(time_range, "24 hours")

            # Single aggregated query instead of N+1 per-service calls
            result = await self.db.execute(sa_text(
                """SELECT
                    service_id,
                    COUNT(*) as total_executions,
                    COUNT(*) FILTER (WHERE success = true) as successful,
                    COUNT(*) FILTER (WHERE success = false) as failed,
                    AVG(execution_time_ms) as avg_response_time,
                    MAX(executed_at) as last_execution
                FROM cds_visual_builder.execution_logs
                WHERE executed_at >= NOW() - :interval::interval
                GROUP BY service_id
                ORDER BY total_executions DESC"""
            ), {"interval": interval})
            rows = result.fetchall()

            all_metrics = {}
            total_executions = 0
            for row in rows:
                sid = row[0]
                executions = row[1]
                total_executions += executions
                all_metrics[sid] = {
                    "total_executions": executions,
                    "successful_executions": row[2],
                    "failed_executions": row[3],
                    "success_rate": round(row[2] / executions * 100, 1) if executions > 0 else 0,
                    "avg_response_time_ms": round(row[4], 1) if row[4] else 0,
                    "last_execution": row[5].isoformat() if row[5] else None
                }

            return {
                "services": all_metrics,
                "summary": {
                    "total_services": len(all_metrics),
                    "total_executions": total_executions,
                    "time_range": time_range
                }
            }

        except Exception as e:
            # Handle table not existing (fresh DB) or other DB errors gracefully
            error_msg = str(e).lower()
            if "does not exist" in error_msg or "relation" in error_msg:
                logger.debug("CDS execution_logs table not yet created — returning empty metrics")
            else:
                logger.error(f"Error getting system metrics: {e}")
            return {"services": {}, "summary": {"total_services": 0, "total_executions": 0}}

    async def update_service_status(self, service_id: str, status: ServiceStatus):
        """
        Update service status in both HAPI FHIR PlanDefinition and local config.

        Maps ServiceStatus to FHIR PlanDefinition status:
        - ACTIVE → "active"
        - DRAFT → "draft"
        - INACTIVE → "retired"
        """
        fhir_status_map = {
            ServiceStatus.ACTIVE: "active",
            ServiceStatus.DRAFT: "draft",
            ServiceStatus.INACTIVE: "retired",
            ServiceStatus.FAILING: "draft",
        }

        # Update local visual builder config
        if self.db:
            try:
                from sqlalchemy import text as sa_text
                await self.db.execute(sa_text(
                    """UPDATE cds_visual_builder.service_configs
                       SET status = :status, updated_at = NOW()
                       WHERE service_id = :sid"""
                ), {"status": status.value.upper(), "sid": service_id})
                await self.db.commit()
            except Exception as e:
                logger.error(f"Error updating local status for {service_id}: {e}")

        # Update HAPI FHIR PlanDefinition if it exists.
        #
        # Visual-builder services live at `PlanDefinition/vb-{service_id}` and
        # have `name=None`, so the prior `?name={service_id}` search returned
        # zero hits and the status update silently no-op'd — the symptom user
        # see was "delete looks like it worked but the service stays in the
        # listing." Try the canonical `vb-{service_id}` id directly; if that
        # 404s (e.g. legacy services without the prefix, or external imports),
        # fall back to walking PlanDefinitions matching the `hook-service-id`
        # extension. Both paths are non-fatal — DB status was already flipped
        # above, so a missed HAPI update at worst leaves a stale listing entry.
        try:
            fhir_status = fhir_status_map.get(status, "draft")
            plan_def = None
            try:
                plan_def = await self.hapi_client.read("PlanDefinition", f"vb-{service_id}")
            except Exception:
                plan_def = None

            if plan_def is None:
                bundle = await self.hapi_client.search("PlanDefinition", {
                    "_count": "200",
                    "status": "active,draft",
                })
                hook_service_id_url = "http://wintehr.local/fhir/StructureDefinition/hook-service-id"
                for entry in bundle.get("entry", []) or []:
                    candidate = entry.get("resource", {})
                    for ext in candidate.get("extension", []) or []:
                        if ext.get("url") == hook_service_id_url and ext.get("valueString") == service_id:
                            plan_def = candidate
                            break
                    if plan_def is not None:
                        break

            if plan_def is not None:
                plan_def["status"] = fhir_status
                await self.hapi_client.update("PlanDefinition", plan_def["id"], plan_def)
                logger.info(f"Updated PlanDefinition/{plan_def['id']} status for {service_id} to {fhir_status}")
            else:
                logger.info(f"No PlanDefinition found for {service_id}; only DB status updated")
        except Exception as e:
            logger.error(f"Error updating FHIR PlanDefinition status for {service_id}: {e}")

    async def delete_service(self, service_id: str, hard_delete: bool = False):
        """
        Delete a CDS service.

        Soft delete (default): Sets status to INACTIVE/retired.
        Hard delete: Removes from database and HAPI FHIR.
        """
        if hard_delete:
            # Remove from local database. Read the row's HAPI canonicals first:
            # a CQL service owns a draft Library (content-hashed) and, once
            # deployed, a stable one, and both must go with the row.
            library_urls: List[str] = []
            if self.db:
                try:
                    from sqlalchemy import text as sa_text
                    row = (await self.db.execute(sa_text(
                        """SELECT library_canonical_url FROM cds_visual_builder.service_configs
                           WHERE service_id = :sid"""
                    ), {"sid": service_id})).fetchone()
                    if row and row[0]:
                        library_urls.append(row[0])
                    # service_versions and execution_logs key on the string id
                    # with no foreign key, so they outlive the row otherwise.
                    for table in ("service_versions", "execution_logs", "service_configs"):
                        await self.db.execute(sa_text(
                            f"DELETE FROM cds_visual_builder.{table} WHERE service_id = :sid"
                        ), {"sid": service_id})
                    await self.db.commit()
                except Exception as e:
                    logger.error(f"Error hard-deleting local config for {service_id}: {e}")


            # Remove PlanDefinition from HAPI FHIR. Three lookup strategies,
            # tried in order — services land in HAPI via different paths
            # depending on origin:
            #   1. vb-{service_id} — the canonical id for visual-builder
            #      services authored through the wizard
            #   2. service_id directly — the id imported services and
            #      manually-uploaded test PlanDefinitions use (e.g. the
            #      data-param-spike-051407 incident)
            #   3. PlanDefinition?name=service_id — fallback for services
            #      whose id was renamed but `name` still matches
            #
            # Each strategy is wrapped so a 404 in one doesn't short-circuit
            # the next. Deletion of PD is non-fatal — the DB row is already
            # gone above, so a missed HAPI delete at worst leaves an orphan
            # PlanDefinition that ServicesTable shows as a "built-in" entry.
            candidate_ids = []
            for read_id in (f"vb-{service_id}", service_id):
                try:
                    pd = await self.hapi_client.read("PlanDefinition", read_id)
                    if pd and pd.get("id"):
                        candidate_ids.append(pd["id"])
                        for lib in pd.get("library") or []:
                            if isinstance(lib, str) and lib not in library_urls:
                                library_urls.append(lib)
                except Exception:
                    pass


            if not candidate_ids:
                try:
                    bundle = await self.hapi_client.search("PlanDefinition", {
                        "name": service_id,
                        "_count": "5",
                    })
                    for entry in bundle.get("entry", []) or []:
                        pd_id = entry.get("resource", {}).get("id")
                        if pd_id and pd_id not in candidate_ids:
                            candidate_ids.append(pd_id)
                except Exception as e:
                    logger.warning(f"PlanDefinition name-search failed for {service_id}: {e}")

            for pd_id in candidate_ids:
                try:
                    await self.hapi_client.delete("PlanDefinition", pd_id)
                    logger.info(f"Hard-deleted PlanDefinition/{pd_id} for {service_id}")
                except Exception as e:
                    logger.error(f"Error deleting PlanDefinition/{pd_id} for {service_id}: {e}")
            if not candidate_ids:
                logger.info(f"No PlanDefinition found in HAPI for {service_id}; DB row removed only")

            # Libraries after the PlanDefinition that referenced them, so no
            # moment exists where a live PlanDefinition points at nothing.
            for canonical in library_urls:
                lib_id = canonical.rsplit("/", 1)[-1].split("|", 1)[0]
                try:
                    await self.hapi_client.delete("Library", lib_id)
                    logger.info(f"Hard-deleted Library/{lib_id} for {service_id}")
                except Exception as e:
                    logger.warning(f"Could not delete Library/{lib_id} for {service_id}: {e}")
        else:

            # Soft delete: set to inactive/retired
            await self.update_service_status(service_id, ServiceStatus.INACTIVE)
            logger.info(f"Soft-deleted service {service_id} (set to INACTIVE)")

    async def get_version_history(self, service_id: str) -> Optional[VersionHistoryResponse]:
        """Get version history from the service_versions table"""
        if not self.db:
            return None
        try:
            from sqlalchemy import text as sa_text
            # Get current version
            current_result = await self.db.execute(sa_text(
                """SELECT version FROM cds_visual_builder.service_configs
                   WHERE service_id = :sid"""
            ), {"sid": service_id})
            current_row = current_result.fetchone()
            current_version = str(current_row[0]) if current_row else "1"

            # Version history. Rows are written by the increment_version
            # trigger (postgres-init/06): each one is the state a logic edit
            # replaced, numbered with the version it had. The current state
            # has no row until the next edit, so a service shows no history
            # until it has been changed once.
            result = await self.db.execute(sa_text(
                """SELECT version, created_by, created_at, cql_source IS NOT NULL, version_notes
                   FROM cds_visual_builder.service_versions
                   WHERE service_id = :sid
                   ORDER BY version DESC"""
            ), {"sid": service_id})
            rows = result.fetchall()
            versions = [
                ServiceVersion(
                    version=str(row[0]),
                    created_by=row[1] or "unknown",
                    created_at=row[2].isoformat() if row[2] else None,
                    change_summary=row[4] or (
                        f"Version {row[0]} ({'CQL' if row[3] else 'visual rule'} as it was before the next edit)"
                    )
                )
                for row in rows
            ]


            return VersionHistoryResponse(
                service_id=service_id,
                current_version=current_version,
                versions=versions
            )
        except Exception as e:
            logger.error(f"Error getting version history for {service_id}: {e}")
            return None

    async def rollback_service(self, service_id: str, request: RollbackRequest) -> Dict[str, Any]:
        """Restore a version snapshot (logic, card, prefetch, CQL) as the current state.

        The UPDATE fires the increment_version trigger, which snapshots the
        state being replaced and bumps `version`, so a rollback is itself a
        new version and can be undone the same way. Visual rules take effect
        immediately (the provider reads the row per hook call). A deployed
        CQL rule is re-materialised at the new version so HAPI evaluates the
        restored CQL and the Library it replaced is deleted.
        """
        if not self.db:
            return {"success": False, "error": "Database not available"}
        try:
            from sqlalchemy import text as sa_text
            target = int(request.target_version)

            result = await self.db.execute(sa_text(
                """SELECT conditions, card_config, display_config, prefetch_config, cql_source
                   FROM cds_visual_builder.service_versions
                   WHERE service_id = :sid AND version = :ver"""
            ), {"sid": service_id, "ver": target})
            row = result.fetchone()
            if not row:
                return {"success": False, "error": f"Version {target} not found"}

            # asyncpg binds a jsonb parameter from text, not from a Python
            # list/dict ("'list' object has no attribute 'encode'", B25).
            def _jsonb(value):
                return None if value is None else json.dumps(value)

            await self.db.execute(sa_text(
                """UPDATE cds_visual_builder.service_configs
                   SET conditions = CAST(:conditions AS jsonb),
                       card_config = CAST(:card_config AS jsonb),
                       display_config = CAST(:display_config AS jsonb),
                       prefetch_config = CAST(:prefetch_config AS jsonb),
                       cql_source = :cql_source,
                       updated_at = NOW()
                   WHERE service_id = :sid"""
            ), {
                "conditions": _jsonb(row[0]),
                "card_config": _jsonb(row[1]),
                "display_config": _jsonb(row[2]),
                "prefetch_config": _jsonb(row[3]),
                "cql_source": row[4],
                "sid": service_id
            })
            await self.db.commit()

            svc = (await self.db.execute(sa_text(
                """SELECT id, version, status, service_type, name, description, hook_type,
                          cql_source, card_config, prefetch_config, library_canonical_url
                   FROM cds_visual_builder.service_configs
                   WHERE service_id = :sid"""
            ), {"sid": service_id})).fetchone()
            new_version = str(svc[1]) if svc else str(target)
            previous_library_url = svc[10] if svc else None

            redeployed = False
            if svc and svc[2] == "ACTIVE" and svc[3] == "cql-based" and svc[7]:
                from .cql_artifact_builder import materialize_cql_service
                artifacts = await materialize_cql_service(
                    service_id=service_id,
                    name=svc[4],
                    description=svc[5],
                    hook_type=svc[6],
                    cql_source=svc[7],
                    card_config=svc[8] or {},
                    prefetch_config=svc[9],
                    visual_service_db_id=svc[0],
                    stable=True,
                    library_version=f"1.0.{svc[1]}",
                )
                await self.db.execute(sa_text(
                    """UPDATE cds_visual_builder.service_configs
                       SET library_canonical_url = :lib, plan_definition_canonical_url = :pd
                       WHERE service_id = :sid"""
                ), {"lib": artifacts.library_canonical_url, "pd": artifacts.plan_definition_canonical_url, "sid": service_id})
                await self.db.commit()
                redeployed = True
                # The Library the row pointed at before (the last edit's draft,
                # or the previous stable one) is orphaned now (B26).
                if previous_library_url and previous_library_url != artifacts.library_canonical_url:
                    old_id = previous_library_url.rsplit("/", 1)[-1].split("|", 1)[0]
                    try:
                        await self.hapi_client.delete("Library", old_id)
                    except Exception as exc:  # noqa: BLE001
                        logger.warning("Could not delete superseded Library/%s: %s", old_id, exc)

            logger.info(f"Rolled back {service_id} to version {target}, now at version {new_version}")
            return {
                "success": True,
                "new_version": new_version,
                "rolled_back_to": str(target),
                "redeployed": redeployed,
                "notes": request.rollback_notes
            }
        except Exception as e:
            logger.error(f"Error rolling back {service_id}: {e}")
            return {"success": False, "error": str(e)}
