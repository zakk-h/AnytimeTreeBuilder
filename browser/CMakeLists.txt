cmake_minimum_required(VERSION 3.20)
project(ArborExplorerBrowser LANGUAGES C CXX)
if(NOT EMSCRIPTEN)
  message(FATAL_ERROR "Configure this target with emcmake cmake")
endif()
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
option(ARBORENUM_MEMORY64 "Build the 16 GB browser engine" OFF)
if(ARBORENUM_MEMORY64)
  # Dependencies must use the same pointer size, not just the final executable.
  add_compile_options(-sMEMORY64=1)
  add_link_options(-sMEMORY64=1)
  set(browser_maximum_memory 17179869184)
else()
  set(browser_maximum_memory 4294967296)
endif()
add_compile_options(-pthread -fexceptions)
add_link_options(-pthread -fexceptions)
include(../ArborEnum/native/cmake/xgboost.cmake)
add_executable(arbor-browser engine.cpp
  ../ArborEnum/native/regression_session.cpp
  ../ArborEnum/native/logistic_session.cpp)
target_include_directories(arbor-browser PRIVATE ../ArborEnum/native)
target_link_libraries(arbor-browser PRIVATE xgboost)
target_compile_options(arbor-browser PRIVATE -Wno-unused-parameter)
target_link_options(arbor-browser PRIVATE
  --no-entry
  "-sEXPORTED_FUNCTIONS=['_arbor_submit','_arbor_poll']"
  "-sEXPORTED_RUNTIME_METHODS=['ccall','UTF8ToString']"
  -sMODULARIZE=1 -sEXPORT_NAME=createArborEngine
  -sENVIRONMENT=web,worker -sPTHREAD_POOL_SIZE=12
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=67108864
  -sMAXIMUM_MEMORY=${browser_maximum_memory} -sSTACK_SIZE=4194304
  -sDEFAULT_PTHREAD_STACK_SIZE=4194304
  -sALLOW_BLOCKING_ON_MAIN_THREAD=0 -sASSERTIONS=1)
set_target_properties(arbor-browser PROPERTIES SUFFIX ".js")
