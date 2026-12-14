/**
 * CDS Presentation Component
 * Handles different presentation modes for CDS cards according to CDS Hooks spec
 */
import React, { useState, useEffect } from 'react';
import {
  Box,
  Paper,
  Alert,
  Button,
  IconButton,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Slide,
  Drawer,
  Typography,
  Stack,
  Chip,
  Badge,
  Tooltip,
  Card,
  CardContent,
  CardActions,
  TextField,
  Select,
  MenuItem,
  FormControl,
  InputLabel,
  Popover,
  Menu
} from '@mui/material';
import {
  Warning as WarningIcon,
  Error as ErrorIcon,
  Info as InfoIcon,
  Close as CloseIcon,
  CheckCircle as CheckCircleIcon,
  Lightbulb as SuggestionIcon,
  Link as LinkIcon,
  Launch as LaunchIcon,
  Snooze as SnoozeIcon,
  Schedule as ScheduleIcon,
  Check as AcknowledgeIcon,
  GppMaybe as OverrideIcon
} from '@mui/icons-material';
import { cdsFeedbackService } from '../../../services/cdsFeedbackService';
import { cdsActionExecutor } from '../../../services/cdsActionExecutor';
import { cdsAlertPersistence } from '../../../services/cdsAlertPersistenceService';

// Presentation modes according to CDS Hooks best practices
import Markdown from '../../common/Markdown';

export const PRESENTATION_MODES = {
  BANNER: 'banner',           // Top banner (for critical alerts)
  SIDEBAR: 'sidebar',         // Side panel
  INLINE: 'inline',           // Inline with content
  POPUP: 'popup',            // Modal dialog
  MODAL: 'modal',            // Hard-stop modal (blocking)
  TOAST: 'toast',            // Toast notification
  CARD: 'card',              // Card format
  COMPACT: 'compact',        // Minimal icon
  DRAWER: 'drawer'           // Slide-out drawer
};

// Predefined override reason codes
export const OVERRIDE_REASONS = {
  PATIENT_PREFERENCE: {
    code: 'patient-preference',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Patient preference or contraindication'
  },
  CLINICAL_JUDGMENT: {
    code: 'clinical-judgment',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Clinical judgment based on patient context'
  },
  ALTERNATIVE_TREATMENT: {
    code: 'alternative-treatment',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Alternative treatment selected'
  },
  RISK_BENEFIT: {
    code: 'risk-benefit',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Risk-benefit analysis favors override'
  },
  FALSE_POSITIVE: {
    code: 'false-positive',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Alert appears to be false positive'
  },
  NOT_APPLICABLE: {
    code: 'not-applicable',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Alert not applicable to this patient'
  },
  EMERGENCY: {
    code: 'emergency',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Emergency situation requires override'
  },
  OTHER: {
    code: 'other',
    system: 'https://wintehr.com/cds-hooks/override-reasons',
    display: 'Other reason (see comments)'
  }
};

const CDSPresentation = ({
  alerts = [],
  mode = PRESENTATION_MODES.INLINE,
  position = 'top',
  onAlertAction,
  onClose,
  autoHide = false,
  hideDelay = 5000,
  maxAlerts = 5,
  allowInteraction = true,
  patientId = null,
  // userId / encounterId are forwarded to cdsActionExecutor so it can
  // auto-fill MedicationRequest.requester / *.encounter on accepted
  // suggestions. Optional — patientId alone is enough for `subject`.
  userId = null,
  encounterId = null
}) => {
  const [open, setOpen] = useState(true);

  // Notify parent when closed
  const handleClose = () => {
    setOpen(false);
    if (onClose) onClose();
  };
  const [selectedAlert, setSelectedAlert] = useState(null);
  // Toast mode: a card can be opened in place to show everything it
  // carries; after the hide delay the stack tucks into a small button
  // rather than being dismissed, so nothing a service sent is lost.
  const [expandedToasts, setExpandedToasts] = useState(() => new Set());
  const [toastsMinimized, setToastsMinimized] = useState(false);
  const [toastsPinned, setToastsPinned] = useState(false);
  const [dismissedAlerts, setDismissedAlerts] = useState(() => {
    // Use persistent storage for dismissed alerts
    if (!patientId) return new Set();
    return cdsAlertPersistence.getDismissedAlerts(patientId);
  });

  // Modal mode state hooks - must be at top level
  const [acknowledgmentReason, setAcknowledgmentReason] = useState('');
  const [showReasonDialog, setShowReasonDialog] = useState(false);
  const [currentAlertForAck, setCurrentAlertForAck] = useState(null);
  
  // Override reason dialog state
  const [showOverrideDialog, setShowOverrideDialog] = useState(false);
  const [currentOverride, setCurrentOverride] = useState(null);
  const [overrideReasonCode, setOverrideReasonCode] = useState('');
  const [overrideUserComment, setOverrideUserComment] = useState('');
  
  // Snooze functionality state
  const [snoozedAlerts, setSnoozedAlerts] = useState(() => {
    // Use persistent storage for snoozed alerts
    if (!patientId) return new Map();
    const persistedSnoozes = cdsAlertPersistence.getSnoozedAlerts(patientId);
    
    // Convert to the expected format for backward compatibility
    const snoozedMap = new Map();
    persistedSnoozes.forEach((snoozeUntil, alertId) => {
      // Generate the key format expected by isAlertSnoozed
      const alertKey = alertId.includes('-') ? alertId : alertId;
      snoozedMap.set(alertKey, new Date(snoozeUntil));
    });
    
    return snoozedMap;
  });
  const [showSnoozeDialog, setShowSnoozeDialog] = useState(false);
  const [alertToSnooze, setAlertToSnooze] = useState(null);
  const [snoozeDuration, setSnoozeDuration] = useState(60); // Default 60 minutes

  // Re-hydrate dismissed + snoozed sets from localStorage whenever
  // patientId CHANGES — during render, not in an effect. The useState()
  // lazy initializers above only run on the first render; if patientId was
  // undefined then (the parent hadn't resolved the current patient yet),
  // the sets start empty. The previous useEffect version hydrated only
  // AFTER paint, so already-acknowledged cards rendered for one frame and
  // then vanished — the "cards appear and immediately disappear" flash.
  // Setting state during render (React's derived-state-from-props pattern)
  // re-renders before anything is painted, so a dismissed card is filtered
  // from the very first visible frame. localStorage reads are synchronous
  // and cheap; this runs only on actual patientId transitions.
  const [hydratedForPatient, setHydratedForPatient] = useState(patientId ?? null);
  if ((patientId ?? null) !== hydratedForPatient) {
    setHydratedForPatient(patientId ?? null);
    if (patientId) {
      setDismissedAlerts(cdsAlertPersistence.getDismissedAlerts(patientId));
      const persistedSnoozes = cdsAlertPersistence.getSnoozedAlerts(patientId);
      const snoozedMap = new Map();
      persistedSnoozes.forEach((snoozeUntil, alertId) => {
        snoozedMap.set(alertId, new Date(snoozeUntil));
      });
      setSnoozedAlerts(snoozedMap);
    } else {
      setDismissedAlerts(new Set());
      setSnoozedAlerts(new Map());
    }
  }

  // State for tracking acknowledged alerts in modal mode
  const [acknowledgedAlerts, setAcknowledgedAlerts] = useState(new Set());

  // State for quick snooze menu
  const [snoozeMenuAnchor, setSnoozeMenuAnchor] = useState(null);
  const [snoozeMenuAlert, setSnoozeMenuAlert] = useState(null);

  // State for compact mode popover
  const [anchorEl, setAnchorEl] = useState(null);
  
  // State for sidebar minimized
  const [sidebarMinimized, setSidebarMinimized] = useState(false);

  // Track icon load errors per alert
  const [iconErrors, setIconErrors] = useState(new Set());

  // Toast auto-hide. It used to mark each card dismissed (and persist that
  // for the session), which threw away the card's detail, suggestions and
  // links eight seconds after showing only its one-line summary. Now the
  // stack minimizes to a button; opening a card or the button pins it.
  useEffect(() => {
    if (!autoHide || mode !== PRESENTATION_MODES.TOAST || toastsPinned || toastsMinimized) return undefined;
    const timer = setTimeout(() => setToastsMinimized(true), hideDelay);
    return () => clearTimeout(timer);
  }, [autoHide, hideDelay, mode, toastsPinned, toastsMinimized, alerts.length]);

  // Handle alert dismissal — use stable key (serviceId+summary) not transient uuid.
  // Pass `suppressFeedback: true` when the caller has already sent its own
  // (richer) CDS feedback for this interaction, so exactly one feedback
  // request fires per user action.
  const handleDismissAlert = (alert, reason = '', permanent = false, { suppressFeedback = false } = {}) => {
    const alertId = `${alert.serviceId}-${alert.summary}`;

    // Update local state
    setDismissedAlerts(prev => new Set([...prev, alertId]));

    // Persist dismissal
    if (patientId) {
      cdsAlertPersistence.dismissAlert(patientId, alertId, reason, permanent);
    }

    // Send feedback to CDS service
    if (!suppressFeedback && alert.uuid && alert.serviceId) {
      cdsFeedbackService.sendFeedback({
        serviceId: alert.serviceId,
        cardUuid: alert.uuid,
        outcome: 'overridden',
        overrideReason: {
          code: 'user-override',
          system: 'https://wintehr.com/cds-hooks/override-reasons',
          display: reason || 'Alert dismissed by user'
        }
      });
    }
    
    // Call parent onAlertAction callback
    if (onAlertAction) {
      onAlertAction(alertId, 'dismiss', reason);
    }
  };

  // Handle alert acknowledgment — "I've seen this" (CDS feedback: accepted)
  const handleAcknowledgeAlert = (alert) => {
    const alertId = `${alert.serviceId}-${alert.summary}`;
    setDismissedAlerts(prev => new Set([...prev, alertId]));
    if (patientId) {
      cdsAlertPersistence.dismissAlert(patientId, alertId, 'acknowledged', false);
    }
    // Send acceptance feedback (not override)
    if (alert.uuid && alert.serviceId) {
      cdsFeedbackService.sendFeedback({
        serviceId: alert.serviceId,
        cardUuid: alert.uuid,
        outcome: 'accepted'
      });
    }
    if (onAlertAction) onAlertAction(alertId, 'acknowledge');
  };

  // Quick snooze from menu (no separate dialog needed)
  const handleQuickSnooze = (alert, durationMinutes) => {
    handleSnoozeAlert(alert, durationMinutes);
    setSnoozeMenuAnchor(null);
    setSnoozeMenuAlert(null);
  };

  // Handle alert snooze — use stable key (serviceId+summary) not transient uuid
  const handleSnoozeAlert = (alert, durationMinutes) => {
    const alertId = `${alert.serviceId}-${alert.summary}`;
    const alertKey = alertId;
    const snoozeUntil = new Date(Date.now() + durationMinutes * 60 * 1000);
    
    // Update local state
    setSnoozedAlerts(prev => {
      const newSnoozed = new Map(prev);
      newSnoozed.set(alertKey, snoozeUntil);
      return newSnoozed;
    });
    
    // Persist snooze
    if (patientId) {
      cdsAlertPersistence.snoozeAlert(patientId, alertId, durationMinutes);
    }
    
    // Send feedback to CDS service
    if (alert.uuid && alert.serviceId) {
      cdsFeedbackService.sendFeedback({
        serviceId: alert.serviceId,
        cardUuid: alert.uuid,
        outcome: 'overridden',
        overrideReason: {
          code: 'snoozed',
          system: 'https://wintehr.com/cds-hooks/override-reasons',
          display: `Alert snoozed for ${durationMinutes} minutes`
        }
      });
    }
    
    // Call parent callback
    if (onAlertAction) {
      onAlertAction(alertId, 'snooze', { durationMinutes, snoozeUntil });
    }
  };

  // Check if alert is snoozed
  const isAlertSnoozed = (alert) => {
    const alertKey = `${alert.serviceId}-${alert.summary}`;
    const snoozeUntil = snoozedAlerts.get(alertKey);
    
    if (snoozeUntil && snoozeUntil > new Date()) {
      return true;
    }
    
    // Remove expired snooze
    if (snoozeUntil) {
      setSnoozedAlerts(prev => {
        const newSnoozed = new Map(prev);
        newSnoozed.delete(alertKey);
        return newSnoozed;
      });
    }
    
    return false;
  };

  const getSeverityIcon = (indicator) => {
    switch (indicator) {
      case 'critical': return <ErrorIcon color="error" />;
      case 'warning': return <WarningIcon color="warning" />;
      case 'info': return <InfoIcon color="info" />;
      default: return <SuggestionIcon color="primary" />;
    }
  };

  const getSeverityColor = (indicator) => {
    switch (indicator) {
      case 'critical': return 'error';
      case 'warning': return 'warning';
      case 'info': return 'info';
      default: return 'primary';
    }
  };

  const handleAlertAction = async (alert, action, suggestion = null) => {
    const alertKey = `${alert.serviceId}-${alert.summary}`;
    
    if (action === 'dismiss') {
      // Check displayBehavior configuration for override requirements
      const requiresAcknowledgment = alert.displayBehavior?.acknowledgmentRequired || false;
      const requiresReason = alert.displayBehavior?.reasonRequired || false;
      
      // Also check card-level configuration for backward compatibility
      const cardRequiresOverride = alert.overrideReasonRequired || false;
      
      if ((requiresAcknowledgment || requiresReason || cardRequiresOverride) && !currentOverride) {
        setCurrentOverride({ 
          alert, 
          suggestion,
          requiresReason: requiresReason || cardRequiresOverride
        });
        setShowOverrideDialog(true);
        return;
      }
      
      setDismissedAlerts(prev => {
        const newSet = new Set([...prev, alertKey]);
        // Save to sessionStorage if patientId is provided
        if (patientId) {
          const sessionKey = `cds-dismissed-alerts-${patientId}`;
          try {
            sessionStorage.setItem(sessionKey, JSON.stringify([...newSet]));
          } catch (e) {
            // Ignore storage errors
          }
        }
        return newSet;
      });

      // Persist via cdsAlertPersistence so the dismissal survives
      // navigation. The component's initial state hydrates from this
      // store (line 130-133), so without this call the alert would
      // re-fire on every patient view despite being dismissed.
      if (patientId) {
        cdsAlertPersistence.dismissAlert(patientId, alertKey, 'clinical-judgment', false);
      }

      // Send override feedback for dismissals
      if (alert.serviceId && alert.uuid) {
        await cdsFeedbackService.sendOverrideFeedback(
          alert.serviceId,
          alert.uuid,
          'clinical-judgment',
          'Alert dismissed by user'
        );
      }
    } else if (action === 'accept' && suggestion) {
      try {
        // Execute the suggestion actions. Pass the hook context so the
        // executor can auto-inject subject/requester/encounter on
        // resources that need them — the wizard generates partial
        // resources without a subject by design (mirroring how the
        // backend executor would fill it in for the OrderSigningDialog
        // path). Without this context, ServiceRequest/Condition/etc.
        // would fail validation here for missing subject.
        const executionResult = await cdsActionExecutor.executeSuggestion(
          alert,
          suggestion,
          { patientId, userId, encounterId }
        );
        
        if (executionResult.success) {
          // Show success notification if available
          if (window.showNotification) {
            window.showNotification('CDS suggestion accepted and executed successfully', 'success');
          }
          
          // Dismiss the alert after successful execution
          setDismissedAlerts(prev => {
            const newSet = new Set([...prev, alertKey]);
            if (patientId) {
              const sessionKey = `cds-dismissed-alerts-${patientId}`;
              try {
                sessionStorage.setItem(sessionKey, JSON.stringify([...newSet]));
              } catch (e) {
                // Ignore storage errors
              }
            }
            return newSet;
          });
          // Persist via cdsAlertPersistence so the dismissal survives
          // navigation. Otherwise the same alert re-fires on every
          // patient view despite the user having accepted the suggestion.
          if (patientId) {
            cdsAlertPersistence.dismissAlert(patientId, alertKey, 'accepted', false);
          }
        } else {
          // Show error notification if available
          if (window.showNotification) {
            window.showNotification('Some actions failed to execute. Check console for details.', 'error');
          }
        }
      } catch (error) {
        console.error('Failed to execute CDS suggestion:', error);
        if (window.showNotification) {
          window.showNotification('Failed to execute CDS suggestion', 'error');
        }
      }
    } else if (action === 'reject' && suggestion) {
      // Send override feedback for rejection
      if (alert.serviceId && alert.uuid) {
        await cdsFeedbackService.sendOverrideFeedback(
          alert.serviceId,
          alert.uuid,
          'clinical-judgment',
          `Suggestion "${suggestion.label}" rejected by user`
        );
      }
    }
    
    if (onAlertAction) {
      onAlertAction(alert, action, suggestion);
    }
    
    if (action === 'accept' || action === 'reject') {
      setSelectedAlert(null);
    }
  };

  const renderSuggestionButton = (suggestion, alert) => (
    <Tooltip
      key={suggestion.uuid}
      title={suggestion.description || ''}
      placement="top"
      arrow
      disableHoverListener={!suggestion.description}
    >
      <Button
        size="small"
        variant="outlined"
        startIcon={<SuggestionIcon />}
        onClick={() => setSelectedAlert({ alert, suggestion })}
      >
        {suggestion.label}
      </Button>
    </Tooltip>
  );

  const renderLinks = (links) => 
    links?.map((link, index) => (
      <Button
        key={`link-${link.label}-${link.url || ''}-${index}`}
        size="small"
        variant="text"
        startIcon={link.type === 'smart' ? <LaunchIcon /> : <LinkIcon />}
        onClick={() => {
          if (link.type === 'smart') {
            // Handle SMART app launch
            // Handle SMART app launch
          } else {
            window.open(link.url, '_blank');
          }
        }}
      >
        {link.label}
      </Button>
    ));

  const renderAlert = (alert, compact = false) => {
    const content = (
      <>
        <Typography variant={compact ? "caption" : "subtitle2"} gutterBottom>
          {alert.summary}
        </Typography>
        {!compact && alert.detail && (
          <Markdown sx={{ mb: 1 }}>{alert.detail}</Markdown>
        )}
        {!compact && alert.source && (
          <Typography variant="caption" color="text.secondary">
            Source: {alert.source.label}
          </Typography>
        )}
      </>
    );

    const actions = allowInteraction ? (
      <Stack direction="row" spacing={1} sx={{ mt: 1, flexWrap: 'wrap', gap: 0.5 }}>
        {/* Suggestions and links first */}
        {alert.suggestions?.map(suggestion =>
          renderSuggestionButton(suggestion, alert)
        )}
        {renderLinks(alert.links)}

        {/* Three-tier actions based on indicator level */}
        {!compact && alert.indicator === 'critical' ? (
          /* Critical: Override only (must provide reason) */
          <Button
            size="small"
            variant="outlined"
            color="error"
            startIcon={<OverrideIcon />}
            onClick={() => handleAlertAction(alert, 'dismiss')}
            sx={{ borderRadius: 0 }}
          >
            Override
          </Button>
        ) : !compact ? (
          /* Info/Warning: Acknowledge + Snooze + Override (for warning) */
          <>
            <Button
              size="small"
              variant="outlined"
              color="success"
              startIcon={<AcknowledgeIcon />}
              onClick={() => handleAcknowledgeAlert(alert)}
              sx={{ borderRadius: 0 }}
            >
              Acknowledge
            </Button>
            <Button
              size="small"
              variant="outlined"
              startIcon={<SnoozeIcon />}
              onClick={(e) => {
                setSnoozeMenuAlert(alert);
                setSnoozeMenuAnchor(e.currentTarget);
              }}
              sx={{ borderRadius: 0 }}
            >
              Snooze
            </Button>
            {alert.indicator === 'warning' && (
              <Button
                size="small"
                variant="outlined"
                color="error"
                startIcon={<OverrideIcon />}
                onClick={() => handleAlertAction(alert, 'dismiss')}
                sx={{ borderRadius: 0 }}
              >
                Override
              </Button>
            )}
          </>
        ) : null}
      </Stack>
    ) : null;

    return { content, actions };
  };

  const activeAlerts = alerts.filter(alert => {
    const alertKey = `${alert.serviceId}-${alert.summary}`;
    return !dismissedAlerts.has(alertKey) && !isAlertSnoozed(alert);
  });
  const visibleAlerts = activeAlerts.slice(0, maxAlerts);
  const hiddenAlertCount = activeAlerts.length - visibleAlerts.length;

  if (visibleAlerts.length === 0) return null;

  // When maxAlerts truncates the list, say so instead of silently hiding
  // the remainder. Rendered at the end of each mode's alert list.
  const renderMoreIndicator = () =>
    hiddenAlertCount > 0 ? (
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: 'block', textAlign: 'center', py: 0.5 }}
      >
        +{hiddenAlertCount} more alert{hiddenAlertCount > 1 ? 's' : ''} not shown
      </Typography>
    ) : null;

  // Interaction dialogs (suggestion-detail, override-reason, snooze) and the
  // quick-snooze menu live here once and render across every presentation
  // mode. Previously each mode rendered its own copy (only popup + inline
  // had them at all), so suggestion-button clicks were no-ops in modal /
  // drawer / compact / card / sidebar / banner / toast and dismissals from
  // popup didn't survive navigation. Each mode return wraps its content
  // with `<>{content}{renderInteractionDialogs()}</>` so the dialogs are
  // available regardless of mode.
  const renderInteractionDialogs = () => (
    <>
      {/* Quick snooze menu (anchored to the snooze button per-card) */}
      <Menu
        anchorEl={snoozeMenuAnchor}
        open={Boolean(snoozeMenuAnchor)}
        onClose={() => { setSnoozeMenuAnchor(null); setSnoozeMenuAlert(null); }}
        sx={{ zIndex: 1500 }}
      >
        <MenuItem onClick={() => snoozeMenuAlert && handleQuickSnooze(snoozeMenuAlert, 15)}>15 minutes</MenuItem>
        <MenuItem onClick={() => snoozeMenuAlert && handleQuickSnooze(snoozeMenuAlert, 60)}>1 hour</MenuItem>
        <MenuItem onClick={() => snoozeMenuAlert && handleQuickSnooze(snoozeMenuAlert, 240)}>4 hours</MenuItem>
        <MenuItem onClick={() => snoozeMenuAlert && handleQuickSnooze(snoozeMenuAlert, 1440)}>24 hours</MenuItem>
      </Menu>

      {/* Suggestion Detail Dialog — confirms a suggestion's actions before
          executing. Opened by `setSelectedAlert({alert, suggestion})` from
          renderSuggestionButton. */}
      {selectedAlert && (
        <Dialog
          open={!!selectedAlert}
          onClose={() => setSelectedAlert(null)}
          maxWidth="sm"
          fullWidth
          sx={{ zIndex: 1500 }}
        >
          <DialogTitle>{selectedAlert.suggestion.label}</DialogTitle>
          <DialogContent>
            <Typography variant="body1">
              {selectedAlert.suggestion.description || 'No description available'}
            </Typography>
            {selectedAlert.suggestion.actions?.map((action, index) => (
              <Typography
                key={`action-${action.description?.substring(0, 20) || ''}-${index}`}
                variant="body2"
                color="text.secondary"
                sx={{ mt: 1 }}
              >
                {action.description}
              </Typography>
            ))}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => handleAlertAction(selectedAlert.alert, 'reject', selectedAlert.suggestion)}>
              Reject
            </Button>
            <Button
              variant="contained"
              onClick={() => handleAlertAction(selectedAlert.alert, 'accept', selectedAlert.suggestion)}
            >
              Accept
            </Button>
          </DialogActions>
        </Dialog>
      )}

      {/* Override Reason Dialog — opened when handleAlertAction(.,'dismiss',.)
          sees acknowledgmentRequired/reasonRequired. Confirms the override
          and dismisses just that one card via handleDismissAlert (which
          persists via cdsAlertPersistence so the dismissal survives
          navigation). */}
      {showOverrideDialog && currentOverride && (
        <Dialog
          open={showOverrideDialog}
          onClose={() => setShowOverrideDialog(false)}
          maxWidth="sm"
          fullWidth
          sx={{ zIndex: 1500 }}
        >
          <DialogTitle>
            {currentOverride.requiresReason ? 'Override Clinical Alert' : 'Acknowledge Alert'}
          </DialogTitle>
          <DialogContent>
            <Typography variant="body1" gutterBottom>
              {currentOverride.requiresReason
                ? `You are overriding a ${currentOverride.alert.indicator} alert. Please provide a reason:`
                : `Please acknowledge this ${currentOverride.alert.indicator} alert before continuing.`}
            </Typography>
            <Alert severity={getSeverityColor(currentOverride.alert.indicator)} sx={{ my: 2 }}>
              <Typography variant="subtitle2">{currentOverride.alert.summary}</Typography>
              {currentOverride.alert.detail && (
                <Markdown>{currentOverride.alert.detail}</Markdown>
              )}
            </Alert>
            {currentOverride.requiresReason && (
              <>
                <FormControl fullWidth sx={{ mt: 2 }}>
                  <InputLabel>Override Reason</InputLabel>
                  <Select
                    value={overrideReasonCode}
                    onChange={(e) => setOverrideReasonCode(e.target.value)}
                    label="Override Reason"
                  >
                    {Object.entries(OVERRIDE_REASONS).map(([key, reason]) => (
                      <MenuItem key={key} value={reason.code}>
                        {reason.display}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
                <TextField
                  fullWidth
                  multiline
                  rows={3}
                  value={overrideUserComment}
                  onChange={(e) => setOverrideUserComment(e.target.value)}
                  placeholder="Additional comments (optional, required for 'Other' reason)..."
                  label="Comments"
                  variant="outlined"
                  sx={{ mt: 2 }}
                />
              </>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => {
              setShowOverrideDialog(false);
              setCurrentOverride(null);
              setOverrideReasonCode('');
              setOverrideUserComment('');
            }}>
              Cancel
            </Button>
            <Button
              variant="contained"
              color="primary"
              onClick={async () => {
                const alert = currentOverride.alert;
                if (currentOverride.requiresReason) {
                  if (!overrideReasonCode || (overrideReasonCode === 'other' && !overrideUserComment.trim())) {
                    return;
                  }
                  // Single feedback sender for the override: this call carries
                  // the rich payload (structured overrideReason + userComment);
                  // handleDismissAlert is told not to send its generic one.
                  if (alert.serviceId && alert.uuid) {
                    await cdsFeedbackService.sendFeedback({
                      serviceId: alert.serviceId,
                      cardUuid: alert.uuid,
                      outcome: 'overridden',
                      overrideReason: OVERRIDE_REASONS[Object.keys(OVERRIDE_REASONS).find(key =>
                        OVERRIDE_REASONS[key].code === overrideReasonCode
                      )],
                      userComment: overrideUserComment
                    });
                  }
                  handleDismissAlert(alert, `${overrideReasonCode}: ${overrideUserComment}`, false, { suppressFeedback: true });
                } else {
                  // CDS Hooks 2.0 defines exactly two feedback outcomes:
                  // 'accepted' and 'overridden'. An acknowledged card is
                  // 'accepted' — 'acknowledged' fails validation in
                  // cdsFeedbackService and never reached the backend.
                  if (alert.serviceId && alert.uuid) {
                    await cdsFeedbackService.sendFeedback({
                      serviceId: alert.serviceId,
                      cardUuid: alert.uuid,
                      outcome: 'accepted'
                    });
                  }
                  handleDismissAlert(alert, 'Acknowledged', false, { suppressFeedback: true });
                }
                setShowOverrideDialog(false);
                setCurrentOverride(null);
                setOverrideReasonCode('');
                setOverrideUserComment('');
              }}
              disabled={currentOverride.requiresReason && (!overrideReasonCode || (overrideReasonCode === 'other' && !overrideUserComment.trim()))}
            >
              {currentOverride.requiresReason ? 'Override Alert' : 'Acknowledge'}
            </Button>
          </DialogActions>
        </Dialog>
      )}

      {/* Snooze Dialog — full snooze flow with all duration options +
          existing-snoozed hint. Quick options live in the Menu above. */}
      {showSnoozeDialog && alertToSnooze && (
        <Dialog open={showSnoozeDialog} onClose={() => setShowSnoozeDialog(false)} maxWidth="xs" fullWidth sx={{ zIndex: 1500 }}>
          <DialogTitle>
            <Stack direction="row" alignItems="center" spacing={1}>
              <SnoozeIcon color="primary" />
              <Typography>Snooze Alert</Typography>
            </Stack>
          </DialogTitle>
          <DialogContent>
            <Typography variant="body2" gutterBottom>
              How long would you like to snooze this alert?
            </Typography>
            <Alert severity={getSeverityColor(alertToSnooze.indicator)} sx={{ my: 2 }}>
              <Typography variant="subtitle2">{alertToSnooze.summary}</Typography>
            </Alert>
            <FormControl fullWidth sx={{ mt: 2 }}>
              <InputLabel>Snooze Duration</InputLabel>
              <Select
                value={snoozeDuration}
                onChange={(e) => setSnoozeDuration(e.target.value)}
                label="Snooze Duration"
              >
                <MenuItem value={15}>15 minutes</MenuItem>
                <MenuItem value={30}>30 minutes</MenuItem>
                <MenuItem value={60}>1 hour</MenuItem>
                <MenuItem value={120}>2 hours</MenuItem>
                <MenuItem value={240}>4 hours</MenuItem>
                <MenuItem value={480}>8 hours</MenuItem>
                <MenuItem value={1440}>24 hours</MenuItem>
              </Select>
            </FormControl>
            {snoozedAlerts.size > 0 && (
              <Typography variant="caption" color="text.secondary" sx={{ mt: 2, display: 'block' }}>
                You have {snoozedAlerts.size} snoozed alert{snoozedAlerts.size > 1 ? 's' : ''}.
              </Typography>
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => {
              setShowSnoozeDialog(false);
              setAlertToSnooze(null);
            }}>
              Cancel
            </Button>
            <Button
              variant="contained"
              color="primary"
              startIcon={<ScheduleIcon />}
              onClick={() => {
                handleSnoozeAlert(alertToSnooze, snoozeDuration);
                setShowSnoozeDialog(false);
                setAlertToSnooze(null);
                if (window.showNotification) {
                  const duration = snoozeDuration < 60
                    ? `${snoozeDuration} minutes`
                    : `${snoozeDuration / 60} hour${snoozeDuration > 60 ? 's' : ''}`;
                  window.showNotification(`Alert snoozed for ${duration}`, 'info');
                }
              }}
            >
              Snooze
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </>
  );

  // Banner mode - Critical alerts at top
  if (mode === PRESENTATION_MODES.BANNER) {
    const criticalAlerts = visibleAlerts.filter(a => a.indicator === 'critical');
    if (criticalAlerts.length === 0) return null;

    return (
      <>
      <Box sx={{
        position: 'sticky',
        top: 0,
        zIndex: 1200,
        width: '100%'
      }}>
        {criticalAlerts.map((alert, index) => {
          const { content, actions } = renderAlert(alert);
          return (
            <Alert
              key={`critical-${alert.summary}-${index}`}
              severity="error"
              action={actions}
              sx={{
                boxShadow: 2
              }}
            >
              {content}
            </Alert>
          );
        })}
        {renderMoreIndicator()}
      </Box>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Toast mode: unobtrusive cards at the bottom corner. Each shows its
  // summary and opens in place to the full card (detail, source, suggestion
  // and link buttons, acknowledge / snooze). The stack minimizes to a
  // button after the hide delay instead of disappearing.
  if (mode === PRESENTATION_MODES.TOAST) {
    const corner = { position: 'fixed', bottom: 16, right: 16, zIndex: 1400 };

    if (toastsMinimized) {
      return (
        <>
          <Box sx={corner}>
            <Button
              size="small"
              variant="contained"
              startIcon={<InfoIcon />}
              onClick={() => { setToastsMinimized(false); setToastsPinned(true); }}
              aria-label={`Show ${visibleAlerts.length} decision support card${visibleAlerts.length === 1 ? '' : 's'}`}
            >
              Decision support · {visibleAlerts.length}
            </Button>
          </Box>
          {renderInteractionDialogs()}
        </>
      );
    }

    const openToast = (alertKey) => {
      setExpandedToasts((prev) => new Set([...prev, alertKey]));
      setToastsPinned(true);
    };
    const closeToast = (alertKey) => setExpandedToasts((prev) => {
      const next = new Set(prev);
      next.delete(alertKey);
      return next;
    });

    return (
      <>
      <Box sx={{
        ...corner,
        display: 'flex',
        flexDirection: 'column-reverse',
        gap: 1,
        width: 'min(420px, calc(100vw - 32px))',
        maxHeight: 'calc(100vh - 120px)',
        overflowY: 'auto',
      }}>
        {visibleAlerts.map((alert, index) => {
          const alertKey = `${alert.serviceId}-${alert.summary}`;
          const isVisible = !dismissedAlerts.has(alertKey) && !isAlertSnoozed(alert);

          if (!isVisible) return null;

          const expanded = expandedToasts.has(alertKey);
          const { content, actions } = renderAlert(alert, !expanded);
          const extras = [
            alert.suggestions?.length && `${alert.suggestions.length} suggestion${alert.suggestions.length === 1 ? '' : 's'}`,
            alert.links?.length && `${alert.links.length} link${alert.links.length === 1 ? '' : 's'}`,
          ].filter(Boolean).join(' · ');
          return (
            <Slide
              key={`toast-${alert.summary}-${index}`}
              direction="left"
              in={isVisible}
              timeout={300}
            >
              <Alert
                severity={getSeverityColor(alert.indicator)}
                onClose={() => handleAlertAction(alert, 'dismiss')}
                // the whole card opens on click; the Details button is the
                // same action for the keyboard
                onClick={expanded ? undefined : () => openToast(alertKey)}
                sx={{
                  boxShadow: 3,
                  // solid: a toast sits over page content and must not let
                  // it show through
                  backgroundColor: 'background.paper',
                  border: '1px solid',
                  borderColor: 'divider',
                  cursor: expanded ? 'default' : 'pointer',
                  '& .MuiAlert-message': { flexGrow: 1, minWidth: 0 },
                  '& .MuiAlert-action': {
                    alignItems: 'flex-start'
                  }
                }}
              >
                {content}
                {expanded ? (
                  <>
                    {actions}
                    <Button size="small" onClick={() => closeToast(alertKey)} sx={{ mt: 0.5, ml: -0.5 }}>
                      Show less
                    </Button>
                  </>
                ) : (
                  <Button
                    size="small"
                    onClick={(event) => { event.stopPropagation(); openToast(alertKey); }}
                    sx={{ display: 'block', mt: 0.25, ml: -0.5, textAlign: 'left' }}
                  >
                    Details{extras ? ` · ${extras}` : ''}
                  </Button>
                )}
              </Alert>
            </Slide>
          );
        })}
        {renderMoreIndicator()}
      </Box>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Popup mode - Modal dialog
  if (mode === PRESENTATION_MODES.POPUP) {
    return (
      <>
      <Dialog open={open} onClose={handleClose} maxWidth="md" fullWidth>
        <DialogTitle>
          Clinical Decision Support
        </DialogTitle>
        <DialogContent>
          <Stack spacing={2}>
            {visibleAlerts.map((alert, index) => {
              const { content, actions } = renderAlert(alert);
              return (
                <Card key={`dialog-${alert.summary}-${index}`} variant="outlined">
                  <CardContent>
                    <Stack direction="row" spacing={1} alignItems="flex-start">
                      {getSeverityIcon(alert.indicator)}
                      <Box sx={{ flex: 1 }}>
                        {content}
                      </Box>
                    </Stack>
                  </CardContent>
                  {actions && <CardActions>{actions}</CardActions>}
                </Card>
              );
            })}
            {renderMoreIndicator()}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={handleClose}>Close</Button>
        </DialogActions>
      </Dialog>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Modal mode - Hard-stop blocking modal with acknowledgment. The dialog
  // takes its severity from the cards in it: a warning card configured as a
  // hard stop used to be announced as "Critical".
  if (mode === PRESENTATION_MODES.MODAL) {
    const hardStopIsCritical = visibleAlerts.some((a) => a.indicator === 'critical');
    const handleAcknowledge = (alert) => {
      const alertId = `${alert.serviceId}-${alert.summary}`;
      
      if (alert.displayBehavior?.reasonRequired) {
        setCurrentAlertForAck(alert);
        setShowReasonDialog(true);
      } else {
        // Mark as acknowledged
        setAcknowledgedAlerts(prev => new Set([...prev, alertId]));
        handleDismissAlert(alert);
        
        // Check if all alerts have been dismissed (for non-reason required case)
        const remainingAlerts = alerts.filter(a => {
          const aId = a.uuid || a.id || `${a.serviceId}-${a.summary}`;
          return aId !== alertId && !dismissedAlerts.has(aId) && !isAlertSnoozed(a) && !acknowledgedAlerts.has(aId);
        });
        
        // Close the modal if no alerts remain
        if (remainingAlerts.length === 0) {
          setOpen(false);
        }
      }
    };

    const handleConfirmAcknowledgment = () => {
      if (currentAlertForAck) {
        const alertId = currentAlertForAck.uuid || currentAlertForAck.id || 
                       `${currentAlertForAck.serviceId}-${currentAlertForAck.summary}`;
        
        // Mark as acknowledged
        setAcknowledgedAlerts(prev => new Set([...prev, alertId]));
        handleDismissAlert(currentAlertForAck, acknowledgmentReason);
        setCurrentAlertForAck(null);
        setAcknowledgmentReason('');
        setShowReasonDialog(false);
        
        // Check if all alerts have been dismissed
        const remainingAlerts = alerts.filter(alert => {
          const aId = `${alert.serviceId}-${alert.summary}`;
          return aId !== alertId && !dismissedAlerts.has(aId) && !isAlertSnoozed(alert) && !acknowledgedAlerts.has(aId);
        });
        
        // Close the modal if no alerts remain
        if (remainingAlerts.length === 0) {
          setOpen(false);
        }
      }
    };

    return (
      <>
        <Dialog 
          open={open} 
          onClose={null} // No close on click outside - hard stop
          maxWidth="md" 
          fullWidth
          disableEscapeKeyDown // Prevent ESC key closing
        >
          <DialogTitle sx={{ bgcolor: hardStopIsCritical ? 'error.main' : 'warning.main', color: 'white' }}>
            <Stack direction="row" alignItems="center" spacing={1}>
              <ErrorIcon />
              <Typography variant="h6">{hardStopIsCritical ? 'Critical alert — action required' : 'Alert — acknowledgment required'}</Typography>
            </Stack>
          </DialogTitle>
          <DialogContent>
            <Alert severity={hardStopIsCritical ? 'error' : 'warning'} sx={{ mb: 2 }}>
              {hardStopIsCritical
                ? 'This is a critical alert that requires your immediate attention before continuing.'
                : 'This service is configured as a hard stop: acknowledge each alert to continue.'}
            </Alert>
            <Stack spacing={2}>
              {visibleAlerts.map((alert, index) => {
                const alertId = `${alert.serviceId}-${alert.summary}`;
                const isAcknowledged = acknowledgedAlerts.has(alertId);
                const { content } = renderAlert(alert);

                return (
                  <Card
                    key={`critical-dialog-${alert.summary}-${index}`}
                    variant="outlined"
                    sx={{ 
                      border: '2px solid', 
                      borderColor: isAcknowledged ? 'success.main' : 'error.main',
                      opacity: isAcknowledged ? 0.7 : 1,
                      bgcolor: isAcknowledged ? 'success.light' : 'transparent'
                    }}
                  >
                    <CardContent>
                      <Stack direction="row" spacing={1} alignItems="flex-start">
                        {isAcknowledged ? (
                          <CheckCircleIcon color="success" />
                        ) : (
                          getSeverityIcon(alert.indicator)
                        )}
                        <Box sx={{ flex: 1 }}>
                          {content}
                          {isAcknowledged && (
                            <Chip 
                              label="Acknowledged" 
                              size="small" 
                              color="success" 
                              sx={{ mt: 1 }}
                              icon={<CheckCircleIcon />}
                            />
                          )}
                        </Box>
                      </Stack>
                    </CardContent>
                    {!isAcknowledged && (
                      <CardActions>
                        <Button 
                          variant="contained" 
                          color="primary"
                          fullWidth
                          onClick={() => handleAcknowledge(alert)}
                        >
                          Acknowledge & Continue
                        </Button>
                      </CardActions>
                    )}
                  </Card>
                );
              })}
              {renderMoreIndicator()}
            </Stack>
          </DialogContent>
          {visibleAlerts.every(alert => {
            const alertId = `${alert.serviceId}-${alert.summary}`;
            return acknowledgedAlerts.has(alertId);
          }) && (
            <DialogActions>
              <Button 
                variant="contained" 
                color="success"
                onClick={() => setOpen(false)}
              >
                All Alerts Acknowledged - Continue
              </Button>
            </DialogActions>
          )}
        </Dialog>

        {/* Acknowledgment Reason Dialog */}
        <Dialog open={showReasonDialog} onClose={null} maxWidth="sm" fullWidth>
          <DialogTitle>Acknowledgment Required</DialogTitle>
          <DialogContent>
            <Typography variant="body1" gutterBottom>
              Please provide a reason for overriding this alert:
            </Typography>
            <TextField
              fullWidth
              multiline
              rows={3}
              value={acknowledgmentReason}
              onChange={(e) => setAcknowledgmentReason(e.target.value)}
              placeholder="Enter reason for override..."
              variant="outlined"
              sx={{ mt: 2 }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setShowReasonDialog(false)}>Cancel</Button>
            <Button 
              variant="contained" 
              onClick={handleConfirmAcknowledgment}
              disabled={!acknowledgmentReason.trim()}
            >
              Confirm Override
            </Button>
          </DialogActions>
        </Dialog>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Drawer mode - Slide-out panel
  if (mode === PRESENTATION_MODES.DRAWER) {
    return (
      <>
      <Drawer
        anchor="right"
        open={open}
        onClose={handleClose}
        PaperProps={{ sx: { width: 400 } }}
      >
        <Box sx={{ p: 2 }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 2 }}>
            <Typography variant="h6">CDS Alerts</Typography>
            <IconButton onClick={handleClose}>
              <CloseIcon />
            </IconButton>
          </Stack>
          <Stack spacing={2}>
            {visibleAlerts.map((alert, index) => {
              const { content, actions } = renderAlert(alert);
              return (
                <Alert
                  key={`standard-${alert.summary}-${index}`}
                  severity={getSeverityColor(alert.indicator)}
                  action={actions}
                >
                  {content}
                </Alert>
              );
            })}
            {renderMoreIndicator()}
          </Stack>
        </Box>
      </Drawer>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Compact mode - Icon with badge that opens a popover
  if (mode === PRESENTATION_MODES.COMPACT) {
    const criticalCount = visibleAlerts.filter(a => a.indicator === 'critical').length;
    const warningCount = visibleAlerts.filter(a => a.indicator === 'warning').length;
    const totalCount = visibleAlerts.length;

    return (
      <>
        <Tooltip title={`${totalCount} CDS alert${totalCount > 1 ? 's' : ''}`}>
          <Badge 
            badgeContent={totalCount} 
            color={criticalCount > 0 ? "error" : warningCount > 0 ? "warning" : "info"}
          >
            <IconButton 
              size="small" 
              color={criticalCount > 0 ? "error" : warningCount > 0 ? "warning" : "info"}
              onClick={(e) => setAnchorEl(e.currentTarget)}
              sx={{ 
                animation: criticalCount > 0 ? 'pulse 2s infinite' : 'none',
                '@keyframes pulse': {
                  '0%': { opacity: 1 },
                  '50%': { opacity: 0.5 },
                  '100%': { opacity: 1 }
                }
              }}
            >
              {getSeverityIcon(criticalCount > 0 ? 'critical' : warningCount > 0 ? 'warning' : 'info')}
            </IconButton>
          </Badge>
        </Tooltip>
        <Popover
          open={Boolean(anchorEl)}
          anchorEl={anchorEl}
          onClose={() => setAnchorEl(null)}
          anchorOrigin={{
            vertical: 'bottom',
            horizontal: 'right',
          }}
          transformOrigin={{
            vertical: 'top',
            horizontal: 'right',
          }}
          PaperProps={{
            sx: { maxWidth: 400, maxHeight: 600 }
          }}
        >
          <Box sx={{ p: 2 }}>
            <Typography variant="h6" gutterBottom>
              CDS Alerts ({totalCount})
            </Typography>
            <Stack spacing={1} sx={{ maxHeight: 500, overflow: 'auto' }}>
              {visibleAlerts.map((alert, index) => {
                const { content, actions } = renderAlert(alert);
                return (
                  <Alert
                    key={`compact-${alert.summary}-${index}`}
                    severity={getSeverityColor(alert.indicator)}
                    action={actions}
                  >
                    {content}
                  </Alert>
                );
              })}
              {renderMoreIndicator()}
            </Stack>
          </Box>
        </Popover>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Card mode - Rich card display
  if (mode === PRESENTATION_MODES.CARD) {
    return (
      <>
      <Stack spacing={2}>
        {visibleAlerts.map((alert, index) => {
          const { content, actions } = renderAlert(alert);

          return (
            <Card
              key={`card-${alert.summary}-${index}`}
              elevation={3}
              sx={{
                borderLeft: 4,
                borderLeftColor: getSeverityColor(alert.indicator) + '.main',
                transition: 'all 0.3s ease',
                '&:hover': {
                  elevation: 6,
                  transform: 'translateY(-2px)'
                }
              }}
            >
              <CardContent>
                <Stack direction="row" spacing={2} alignItems="flex-start">
                  <Box sx={{ pt: 0.5 }}>
                    {getSeverityIcon(alert.indicator)}
                  </Box>
                  <Box sx={{ flex: 1 }}>
                    {content}
                    {alert.source && (
                      <Stack direction="row" spacing={1} sx={{ mt: 2 }}>
                        <Chip
                          label={alert.source.label}
                          size="small"
                          variant="outlined"
                          icon={alert.source.icon && !iconErrors.has(alert.source.icon) ? (
                            <img
                              src={alert.source.icon}
                              alt={alert.source.label}
                              width={16}
                              height={16}
                              onError={() => setIconErrors(prev => new Set([...prev, alert.source.icon]))}
                            />
                          ) : null}
                        />
                        <Chip
                          label={new Date(alert.timestamp).toLocaleTimeString()}
                          size="small"
                          variant="outlined"
                          icon={<ScheduleIcon />}
                        />
                      </Stack>
                    )}
                  </Box>
                </Stack>
              </CardContent>
              {actions && (
                <CardActions sx={{ px: 2, pb: 2 }}>
                  {actions}
                </CardActions>
              )}
            </Card>
          );
        })}
        {renderMoreIndicator()}
      </Stack>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Sidebar mode - Fixed side panel
  if (mode === PRESENTATION_MODES.SIDEBAR) {
    // Show minimized version
    if (sidebarMinimized) {
      return (
        <>
        <Paper
          elevation={3}
          sx={{
            position: 'fixed',
            right: 8,
            top: '50%',
            transform: 'translateY(-50%)',
            zIndex: 1100,
            borderRadius: 2
          }}
        >
          <Tooltip title={`${visibleAlerts.length} CDS Alerts - Click to expand`}>
            <IconButton
              onClick={() => setSidebarMinimized(false)}
              color={visibleAlerts.some(a => a.indicator === 'critical') ? 'error' :
                     visibleAlerts.some(a => a.indicator === 'warning') ? 'warning' : 'info'}
              sx={{ p: 2 }}
            >
              <Badge badgeContent={visibleAlerts.length} color="error">
                {getSeverityIcon(visibleAlerts[0]?.indicator || 'info')}
              </Badge>
            </IconButton>
          </Tooltip>
        </Paper>
        {renderInteractionDialogs()}
        </>
      );
    }

    // Show full sidebar
    return (
      <>
      <Paper
        elevation={3}
        sx={{
          position: 'fixed',
          right: 0,
          top: '64px', // Below app bar
          bottom: 0,
          width: 350,
          zIndex: 1100,
          overflow: 'hidden',
          display: 'flex',
          flexDirection: 'column',
          borderLeft: 2,
          borderLeftColor: 'divider'
        }}
      >
        <Box sx={{ 
          p: 2, 
          borderBottom: 1, 
          borderBottomColor: 'divider',
          bgcolor: 'background.paper'
        }}>
          <Stack direction="row" justifyContent="space-between" alignItems="center">
            <Typography variant="h6">
              CDS Alerts ({visibleAlerts.length})
            </Typography>
            <Tooltip title="Minimize sidebar">
              <IconButton 
                size="small" 
                onClick={() => setSidebarMinimized(true)}
              >
                <CloseIcon />
              </IconButton>
            </Tooltip>
          </Stack>
        </Box>
        <Box sx={{ 
          flex: 1, 
          overflow: 'auto',
          p: 2
        }}>
          <Stack spacing={2}>
            {visibleAlerts.map((alert, index) => {
              const { content, actions } = renderAlert(alert);
              return (
                <Card
                  key={`sidebar-${alert.summary}-${index}`}
                  variant="outlined"
                  sx={{
                    borderColor: getSeverityColor(alert.indicator) + '.main'
                  }}
                >
                  <CardContent sx={{ pb: 1 }}>
                    <Stack direction="row" spacing={1} alignItems="flex-start">
                      {getSeverityIcon(alert.indicator)}
                      <Box sx={{ flex: 1 }}>
                        {content}
                      </Box>
                    </Stack>
                  </CardContent>
                  {actions && (
                    <CardActions sx={{ pt: 0 }}>
                      <Box sx={{ width: '100%' }}>
                        {actions}
                      </Box>
                    </CardActions>
                  )}
                </Card>
              );
            })}
            {renderMoreIndicator()}
          </Stack>
        </Box>
      </Paper>
      {renderInteractionDialogs()}
      </>
    );
  }

  // Default inline mode
  return (
    <>
    <Stack spacing={1}>
      {visibleAlerts.map((alert, index) => {
        const { content, actions } = renderAlert(alert);
        return (
          <Alert
            key={`inline-${alert.summary}-${index}`}
            severity={getSeverityColor(alert.indicator)}
            action={actions}
          >
            {content}
          </Alert>
        );
      })}
      {renderMoreIndicator()}
    </Stack>

      {renderInteractionDialogs()}
    </>
  );
};

export default CDSPresentation;