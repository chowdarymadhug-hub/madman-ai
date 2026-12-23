package com.madman.platform;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.server.ResponseStatusException;

import java.util.Map;

@RestControllerAdvice(assignableTypes={StudentPortal.class,PortalRecords.class,AskTai.class,AdminMaintenance.class,AdminAccount.class,AdminChanges.class,TrainingWorkspace.class,LearnerAccess.class})
class PortalErrorResponses {
    @ExceptionHandler(ResponseStatusException.class)
    ResponseEntity<?> error(ResponseStatusException error) {
        return ResponseEntity.status(error.getStatusCode()).body(Map.of("error",
                Map.of("code","PORTAL_REQUEST_FAILED","message",
                        error.getReason()==null?"The portal request failed.":error.getReason())));
    }
}
