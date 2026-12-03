package org.opensac.wicitapi.directions;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.WebMvcTest;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.assertj.MockMvcTester;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

@WebMvcTest(AddressLookupController.class)
@ActiveProfiles("test")
class AddressLookupControllerTest {
    @Autowired
    private MockMvcTester mvc;

    @MockitoBean
    private AddressLookupService service;

    @Test
    void returnsMatchesWithoutCachingTheAddress() {
        when(service.lookup("915 I Street, Sacramento, CA"))
                .thenReturn(List.of(new AddressLookupService.AddressMatch("Sacramento City Hall", 38.581, -121.493)));

        assertThat(mvc.post().uri("/api/directions/address")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"address":"915 I Street, Sacramento, CA"}
                        """))
                .hasStatusOk()
                .hasHeader("Cache-Control", "no-store")
                .bodyJson()
                .extractingPath("$[0].label").isEqualTo("Sacramento City Hall");
    }

    @Test
    void rejectsBlankAddressesBeforeCallingTheGeocoder() {
        assertThat(mvc.post().uri("/api/directions/address")
                .contentType(MediaType.APPLICATION_JSON)
                .content("""
                        {"address":"  "}
                        """))
                .hasStatus(HttpStatus.BAD_REQUEST);
        verifyNoInteractions(service);
    }
}
