// The HTTP-free browser transport. Sessions, XGBoost, graph queries and exact
// analyses are the same C++ implementations used by the desktop application.
#include "live_session.hpp"
#include <emscripten/emscripten.h>
#include <future>

using namespace arborenum::live;
using arborenum::service::SessionApi;
namespace {
std::mutex session_mutex;
std::shared_ptr<SessionApi> session;
uint64_t next_session = 1;
std::map<int, std::future<std::string>> jobs; // Accessed only by the JS worker.
int next_job = 1;
std::string polled;

json response(json body, int status = 200) {
    return {{"status", status}, {"body", std::move(body)}};
}
json route(const std::string& method, const std::string& path,
           const std::string& id, const json& body) {
    if (method == "GET" && path == "health")
        return response({{"service", "arborenum-native-builder"}, {"protocol", 2}, {"runtime", "wasm"}, {"maximum_memory_mb", sizeof(void*) == 8 ? 16384 : 4096}});
    if (method == "GET" && path == "session") {
        std::lock_guard lock(session_mutex);
        return response(session ? session->status() : json(nullptr));
    }
    if (method == "POST" && path == "session") {
        std::shared_ptr<SessionApi> previous, current;
        {
            std::lock_guard lock(session_mutex);
            if (session && !session->done())
                return response({{"error", "Stop your running enumeration before starting another dataset"}}, 409);
            auto settings = body.value("settings", json::object());
            const double memory = settings.value("memory_limit_mb", -1.0);
            constexpr double maximum_memory_mb = sizeof(void*) == 8 ? 16384 : 4096;
            if (memory != -1 && (memory <= 0 || memory > maximum_memory_mb))
                throw std::invalid_argument("Memory limit exceeds this browser engine's capacity; use -1 for no search limit");
            settings["memory_limit_mb"] = memory;
            auto normalized = body;
            normalized["settings"] = settings;
            const auto task = body.value("task", std::string("classification"));
            const auto key = std::to_string(next_session++);
            if (task == "regression") current = arborenum::service::make_regression_session(key, normalized);
            else if (task == "logistic") current = arborenum::service::make_logistic_session(key, normalized);
            else if (task == "classification") current = std::make_shared<Session>(key, Dataset::parse(body), Settings::parse(settings));
            else throw std::invalid_argument("Unknown training task");
            previous = std::exchange(session, current);
        }
        // Destruction can join the previous owner thread; never hold the mutex.
        if (previous) previous->shutdown();
        return response(current->status(), 202);
    }
    std::shared_ptr<SessionApi> current;
    { std::lock_guard lock(session_mutex); current = session; }
    if (!current) return response({{"error", "No enumeration in this browser tab"}}, 404);
    if (id.empty() || current->status().at("session_id") != id)
        return response({{"error", "Session changed; reconnect to your current session"}}, 409);
    if (method == "GET" && path == "meta") return response(current->metadata());
    if (method != "POST") return response({{"error", "Unknown browser operation"}}, 404);
    if (path == "node" || path == "complete" || path == "analyze") return response(current->query(path, body));
    if (path == "budget") {
        current->request_budget(body.at("budget").get<double>());
        return response(current->status(), 202);
    }
    if (path == "stop") { current->stop(); return response(current->status(), 202); }
    if (path == "analysis-start") return response(current->start_analysis(body), 202);
    if (path == "analysis-result") return response(current->analysis_result(body.at("token")));
    if (path == "analysis-progress") return response(current->analysis_progress(body.at("token")));
    if (path == "cancel-query") {
        current->cancel_analysis(body.at("token"));
        return response({{"cancel_requested", true}}, 202);
    }
    return response({{"error", "Unknown browser operation"}}, 404);
}
}

extern "C" {
// Calls return immediately, keeping the worker event loop available for Stop,
// cancellation and status while the owner thread enumerates or answers queries.
EMSCRIPTEN_KEEPALIVE int arbor_submit(const char* method, const char* path,
                                    const char* id, const char* input) {
    if (jobs.size() >= 8) return 0;
    const int key = next_job++;
    jobs.emplace(key, std::async(std::launch::async,
        [method = std::string(method), path = std::string(path),
         id = std::string(id), input = std::string(input)] {
            try { return route(method, path, id, json::parse(input)).dump(); }
            catch (const QueryUnavailable& error) { return response({{"error", error.what()}}, 503).dump(); }
            catch (const std::exception& error) { return response({{"error", error.what()}}, 400).dump(); }
        }));
    return key;
}
EMSCRIPTEN_KEEPALIVE const char* arbor_poll(int key) {
    const auto it = jobs.find(key);
    if (it == jobs.end()) {
        polled = response({{"error", "Unknown browser request"}}, 400).dump();
    } else {
        if (it->second.wait_for(std::chrono::seconds(0)) != std::future_status::ready) return nullptr;
        polled = it->second.get();
        jobs.erase(it);
    }
    return polled.c_str();
}
}
