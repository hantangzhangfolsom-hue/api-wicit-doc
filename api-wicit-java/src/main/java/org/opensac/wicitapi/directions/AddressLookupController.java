package org.opensac.wicitapi.directions;

import io.swagger.v3.oas.annotations.Operation;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
public class AddressLookupController {
    private final AddressLookupService service;

    public AddressLookupController(AddressLookupService service) {
        this.service = service;
    }

    // Use a body so a starting address doesn't appear in WICit's request URL.
    @PostMapping("/api/directions/address")
    @Operation(summary = "Find coordinates for a US street address")
    public ResponseEntity<List<AddressLookupService.AddressMatch>> lookup(
            @Valid @RequestBody AddressLookup request
    ) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(service.lookup(request.address()));
    }

    public record AddressLookup(@NotBlank @Size(max = 200) String address) {}
}
