package org.opensac.wicitapi.directions;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.web.server.ResponseStatusException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/** Resolves US street addresses using the Census Geocoder. */
@Service
public class AddressLookupService {
    private static final String GEOCODER =
            "https://geocoding.geo.census.gov/geocoder/locations/onelineaddress";

    private final HttpClient client = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5))
            .build();
    private final JsonMapper mapper;

    public AddressLookupService(JsonMapper mapper) {
        this.mapper = mapper;
    }

    public List<AddressMatch> lookup(String address) {
        String query = "?benchmark=Public_AR_Current&format=json&address="
                + URLEncoder.encode(address.strip(), StandardCharsets.UTF_8);
        var request = HttpRequest.newBuilder(URI.create(GEOCODER + query))
                .header("Accept", "application/json")
                .timeout(Duration.ofSeconds(10))
                .GET()
                .build();
        try {
            var response = client.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() != 200) {
                throw unavailable();
            }
            return readMatches(mapper.readTree(response.body()));
        } catch (IOException | JacksonException exception) {
            throw unavailable();
        } catch (InterruptedException exception) {
            Thread.currentThread().interrupt();
            throw unavailable();
        }
    }

    private static List<AddressMatch> readMatches(JsonNode body) {
        var results = body.path("result").path("addressMatches");
        if (!results.isArray()) {
            throw unavailable();
        }
        var matches = new ArrayList<AddressMatch>();
        for (var entry : results) {
            var label = entry.path("matchedAddress").asString("");
            var coordinates = entry.path("coordinates");
            double latitude = coordinates.path("y").asDouble(Double.NaN);
            double longitude = coordinates.path("x").asDouble(Double.NaN);
            if (!label.isBlank() && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
                var match = new AddressMatch(label, latitude, longitude);
                if (!matches.contains(match)) {
                    matches.add(match);
                }
            }
        }
        return matches;
    }

    private static ResponseStatusException unavailable() {
        return new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Address lookup is temporarily unavailable.");
    }

    public record AddressMatch(String label, double latitude, double longitude) {}
}
