(ns cljdpad.server
  "Compile service for the ClojureDart playground.

  Keeps one warm cljd compiler (and its Dart analyzer subprocess) and turns
  a ClojureDart namespace into Dart source. The browser compiles and runs that
  Dart with the in-browser DartPad SDK, so this is the only server-side step."
  (:require [cljd.build :as build]
            [cljd.compiler :as compiler]
            [clojure.data.json :as json]
            [clojure.java.io :as io]
            [clojure.string :as str])
  (:import [com.sun.net.httpserver HttpExchange HttpHandler HttpServer]
           [java.net InetSocketAddress]))

(def scratch-dir "scratch")

;; Each compile gets a new recompile count, which cljd appends to top-level
;; def names (home$v3). Dart hot reload keeps the value of a global field it
;; already initialized, so without a new name an edited def keeps its old value.
(def ^:private compile-count (atom 0))

;; Namespaces precompiled at startup and shipped to the browser once.
(def runtime-nses '[cljd.core cljd.string cljd.flutter cljd.walk cljd.set cljd.dart.isolates])

(defn- lib-files
  "Dart files for the given namespaces, keyed by workspace path (lib/...)."
  [nses]
  (into (sorted-map)
    (for [ns nses
          :let [lib (get-in @compiler/nses [ns :lib])]
          :when lib]
      [lib (slurp lib)])))

(defn- user-ns-name [source]
  (let [ns (compiler/peek-ns (java.io.StringReader. source))]
    (cond
      (nil? ns) (throw (ex-info "The source has no (ns ...) form." {}))
      (str/starts-with? (name ns) "cljd.")
      (throw (ex-info "cljd.* namespaces are reserved for the runtime." {:ns ns}))
      :else ns)))

(defn- error-message [e]
  (->> (iterate ex-cause e)
    (take-while some?)
    (keep ex-message)
    distinct
    (str/join "\n")))

(defn compile-source
  "Compiles one ClojureDart namespace. Returns {:ns .. :lib .. :files {path dart}}.
  :lib is the namespace's library relative to lib/. :files holds that library
  and every cljd library outside the precompiled runtime (such as
  cljd.math), which a browser that only fetched /runtime.json may lack."
  [source]
  (let [ns (user-ns-name source)
        [cljd-path] (compiler/ns-to-paths ns)
        file (io/file scratch-dir cljd-path)]
    (io/make-parents file)
    (spit file source)
    (compiler/recompile #{ns} (swap! compile-count inc))
    {:ns (str ns)
     :lib (subs (get-in @compiler/nses [ns :lib]) (count compiler/*lib-path*))
     :files (lib-files (cons ns (for [k (keys @compiler/nses)
                                      :when (and (symbol? k)
                                              (str/starts-with? (name k) "cljd.")
                                              (not (some #{k} runtime-nses)))]
                                  k)))}))

(def ^:private lock (Object.))

(defn- accepts-gzip? [^HttpExchange ex]
  (boolean (some-> (.getFirst (.getRequestHeaders ex) "Accept-Encoding") (str/includes? "gzip"))))

(defn- gzip ^bytes [^bytes bytes]
  (let [out (java.io.ByteArrayOutputStream.)]
    (with-open [z (java.util.zip.GZIPOutputStream. out)] (.write z bytes))
    (.toByteArray out)))

(defn- respond [^HttpExchange ex status body]
  (let [json-bytes (.getBytes ^String (json/write-str body) "UTF-8")
        ;; /runtime.json is ~3 MB of Dart source, which gzips about 10x.
        gzip? (and (< 1024 (alength json-bytes)) (accepts-gzip? ex))
        bytes (if gzip? (gzip json-bytes) json-bytes)
        headers (.getResponseHeaders ex)]
    (.set headers "Content-Type" "application/json; charset=utf-8")
    (.set headers "Vary" "Accept-Encoding")
    (when gzip? (.set headers "Content-Encoding" "gzip"))
    (.set headers "Access-Control-Allow-Origin" "*")
    (.set headers "Access-Control-Allow-Headers" "content-type")
    (.sendResponseHeaders ex status (alength bytes))
    (with-open [out (.getResponseBody ex)] (.write out bytes))))

(defn- handler [f]
  (reify HttpHandler
    (handle [_ ex]
      (try
        (if (= "OPTIONS" (.getRequestMethod ex))
          (respond ex 204 nil)
          (respond ex 200 (f ex)))
        (catch Throwable e
          (respond ex 500 {:error (str e)}))))))

(def ^:private content-types
  {"html" "text/html; charset=utf-8" "css" "text/css" "js" "text/javascript"
   "mjs" "text/javascript" "json" "application/json" "wasm" "application/wasm"
   "svg" "image/svg+xml" "tar" "application/x-tar" "otf" "font/otf"
   "ttf" "font/ttf" "png" "image/png"})

(defn- static-handler
  "Serves files under root, preferring a precompressed `<file>.gz` sibling
  when the client accepts gzip. The DartPad SDK is ~320 MB raw, ~60 MB gzipped.
  Responses carry an ETag, so a browser revalidates its cached copy (304)
  instead of downloading the SDK again on every visit."
  [root]
  (let [root (.getCanonicalFile (io/file root))]
    (reify HttpHandler
      (handle [_ ex]
        (with-open [_ ex]
          (let [path (.getPath (.getRequestURI ex))
                file (.getCanonicalFile (io/file root (str "." (cond-> path (str/ends-with? path "/") (str "index.html")))))
                gz (io/file (str file ".gz"))
                gzip? (and (.exists gz) (accepts-gzip? ex))
                headers (.getResponseHeaders ex)]
            (if-not (and (str/starts-with? (str file) (str root)) (.isFile file))
              (.sendResponseHeaders ex 404 -1)
              (let [body (if gzip? gz file)
                    etag (format "\"%x-%x%s\"" (.lastModified body) (.length body) (if gzip? "-gz" ""))]
                (.set headers "Content-Type"
                  (content-types (re-find #"[^.]+$" (.getName file)) "application/octet-stream"))
                (.set headers "Cache-Control" "no-cache")
                (.set headers "ETag" etag)
                (.set headers "Vary" "Accept-Encoding")
                (if (= etag (.getFirst (.getRequestHeaders ex) "If-None-Match"))
                  (.sendResponseHeaders ex 304 -1)
                  (do
                    (when gzip? (.set headers "Content-Encoding" "gzip"))
                    (.sendResponseHeaders ex 200 (.length body))
                    (with-open [out (.getResponseBody ex)]
                      (io/copy body out))))))))))))

(defn -main [& [port]]
  (binding [build/*deps* {:cljd/opts {:kind :flutter}}
            compiler/*lib-path* "lib/"
            compiler/*hosted* true
            compiler/*emit-host-fns* true
            compiler/*expected-dart-version* nil
            compiler/analyzer-info nil]
    ;; Starts cljd's analyzer helper the way cljd.build/build does.
    (let [{:keys [version executable] :as sdk-info} (#'build/dart-sdk-info)
          analyzer-dir (build/ensure-cljd-analyzer! sdk-info)]
      (set! compiler/*expected-dart-version* version)
      (set! compiler/analyzer-info
        (compiler/mk-live-analyzer-info
          (build/exec {:async true :in nil :out nil :dir analyzer-dir}
            executable "bin/analyzer.dart" (System/getProperty "user.dir")))))
    (println "Precompiling runtime" runtime-nses)
    (time (run! compiler/compile runtime-nses))
    (let [runtime (assoc (lib-files runtime-nses) "pubspec.yaml" (slurp "pubspec.yaml"))
          ;; Handlers run on the server's thread, which does not inherit
          ;; these bindings, so capture them.
          compile! (bound-fn [source]
                     (locking lock
                       (try
                         (compile-source source)
                         (catch Exception e
                           {:error (error-message e)}))))
          recompile! (bound-fn [ns]
                       (locking lock
                         (try
                           (compiler/recompile #{ns} 0)
                           {:ns (str ns) :lib (get-in @compiler/nses [ns :lib])}
                           (catch Exception e
                             {:error (error-message e)}))))
          dev-eval! (bound-fn [code]
                      (locking lock
                        (binding [*ns* (the-ns 'cljdpad.server)]
                          (try
                            {:value (pr-str (eval (read-string code)))}
                            (catch Throwable e
                              {:error (error-message e)})))))
          server (HttpServer/create (InetSocketAddress. (parse-long (or port "8790"))) 0)]
      (.createContext server "/runtime.json" (handler (fn [_] {:files runtime})))
      (.createContext server "/compile"
        (handler (fn [^HttpExchange ex]
                   (let [{:strs [source]} (json/read-str (slurp (.getRequestBody ex) :encoding "UTF-8"))]
                     (compile! source)))))
      (when (System/getenv "CLJDPAD_DEV")
        ;; /eval evaluates Clojure in this JVM and /recompile recompiles any
        ;; namespace, including cljd.compiler for the self-hosted build.
        ;; Development only: never enable on a public deployment.
        (.createContext server "/eval"
          (handler (fn [^HttpExchange ex]
                     (dev-eval! (slurp (.getRequestBody ex) :encoding "UTF-8")))))
        (.createContext server "/recompile"
          (handler (fn [^HttpExchange ex]
                     (let [{:strs [ns]} (json/read-str (slurp (.getRequestBody ex) :encoding "UTF-8"))]
                       (recompile! (symbol ns)))))))
      (.createContext server "/" (static-handler "../web/build"))
      (.setExecutor server (java.util.concurrent.Executors/newCachedThreadPool))
      (.start server)
      (println "cljd compile service listening on" (.getAddress server))
      @(promise))))
