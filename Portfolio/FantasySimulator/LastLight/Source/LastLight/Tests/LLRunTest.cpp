#include "Misc/AutomationTest.h"
#include "Rules/LLLamps.h"
#include "Rules/LLRaid.h"
#include "Rules/LLSave.h"
#include "Rules/LLRun.h"
#include "Sound/SoundWave.h"

#if WITH_DEV_AUTOMATION_TESTS
static const auto Flags = EAutomationTestFlags::EditorContext | EAutomationTestFlags::ClientContext | EAutomationTestFlags::EngineFilter;

static void HearAll(FLLRun& R) { for (const FString& W : R.AtTable()) { R.Serve(W); for (const FLLLine& L : R.LinesFor(W)) R.Hear(L); } }

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLRulesTest, "LastLight.Rules", Flags)
bool FLLRulesTest::RunTest(const FString&)
{
	FLLStory S; FString Err;
	if (!TestTrue(TEXT("자료 읽기"), S.Load(Err))) { AddError(Err); return false; }

	int32 RealFirst = 0, RealThird = 0, Solvable = 0, Total = 0;
	for (int32 Seed = 0; Seed < 400; ++Seed)
	{
		FLLRun R(S, Seed);
		for (int32 N = 1; N <= 3; ++N)
		{
			HearAll(R);
			const TArray<FString> Calls = R.Calls();
			TestTrue(TEXT("부를 말이 비공개 둘 이상"), Calls.FilterByPredicate([&](const FString& F) { return !S.Facts[F].bPublic; }).Num() >= 2);
			TestTrue(TEXT("부를 말은 숫자 키 안"), Calls.Num() <= 9);
			R.StartNight();
			if (N == 1) RealFirst += R.Voices[0].bReal;
			if (N == 3) RealThird += R.Voices[0].bReal;
			// 공개되지 않고 새지 않은 부름 하나만으로 가를 수 있어야 한다.
			int32 Real = -1;
			for (int32 V = 0; V < R.Voices.Num(); ++V)
				for (const FString& F : Calls)
					if (!S.Facts[F].bPublic && !R.IsLeaked(F))
					{
						++Total; const FLLReply A = R.Ask(V, F); const bool bSaysTrue = A.Text == S.Facts[F].True;
						Solvable += bSaysTrue == R.Voices[V].bReal;
						if (bSaysTrue) Real = V;
						break;
					}
			if (Real >= 0) R.Hand(Real); else R.Repel(0);
			R.EndNight();
		}
		TestTrue(TEXT("잘 묻는 사람은 속지 않는다"), !R.Results.Contains(ELLResult::Fooled) && !R.Results.Contains(ELLResult::Hurt));
		TestTrue(TEXT("사흘 뒤 끝난다"), R.IsOver());
	}
	TestEqual(TEXT("안 샌 부름은 언제나 가른다"), Solvable, Total);
	TestTrue(TEXT("첫 밤 진짜 비율"), RealFirst > 110 && RealFirst < 210);
	TestTrue(TEXT("셋째 밤 진짜 비율"), RealThird > 190 && RealThird < 290);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLLeakTest, "LastLight.Leak", Flags)
bool FLLLeakTest::RunTest(const FString&)
{
	FLLStory S; FString Err; if (!S.Load(Err)) { AddError(Err); return false; }
	FLLRun R(S, 1); HearAll(R); R.StartNight(); R.EndNight(); HearAll(R); R.StartNight();
	const int32 Real = R.Voices[0].bReal ? 0 : 1, Fake = 1 - Real;
	const FString A = TEXT("haeon_song"), B = TEXT("haeon_coin");
	TestEqual(TEXT("안 샌 답은 모른다"), R.Ask(Fake, A).Text, S.Facts[A].Fake);
	TestFalse(TEXT("틀린 대답은 새지 않는다"), R.IsLeaked(A));
	TestEqual(TEXT("빈것은 똑같이 되풀이한다"), R.Ask(Fake, A).Text, S.Facts[A].Fake);
	TestEqual(TEXT("사람은 안다"), R.Ask(Real, B).Text, S.Facts[B].True);
	TestEqual(TEXT("옆에서 들은 답은 따라 한다"), R.Ask(Fake, B).Text, S.Facts[B].True);
	TestEqual(TEXT("사람은 두 번째에 짜증을 낸다"), R.Ask(Real, B).Text, S.Facts[B].Again);
	TestEqual(TEXT("빈것은 짜증을 모른다"), R.Ask(Fake, B).Text, S.Facts[B].True);
	TestEqual(TEXT("벽보 질문은 둘 다 맞힌다"), R.Ask(Fake, TEXT("haeon_cap")).Text, S.Facts[TEXT("haeon_cap")].True);
	R.Hand(Fake); R.EndNight();
	TestEqual(TEXT("속은 이유를 되짚는다"), R.RecapLine().Text, S.Facts[A].Recap);

	FLLRun D(S, 3); D.Serve(TEXT("baru")); D.StartNight(); D.EndNight(); D.StartNight(); D.EndNight(); HearAll(D);
	TestTrue(TEXT("셋째 저녁의 외침은 샌다"), D.IsLeaked(TEXT("soeun_leek")) || D.IsLeaked(TEXT("nuri_seat")));
	D.StartNight(); TestFalse(TEXT("먼저 부르기 전에는 묻지 않는다"), D.WantsDoubt(0));
	D.Ask(0, D.Calls()[0]); TestTrue(TEXT("셋째 밤엔 상대도 묻는다"), D.WantsDoubt(0));
	D.BeginDoubt(0); const bool bReal = D.Voices[0].bReal;
	TestEqual(TEXT("빈것은 틀린 답도 받아들인다"), D.AnswerDoubt(0, TEXT("nuri")), !bReal);
	TestTrue(TEXT("맞는 답은 누구나 받아들인다"), D.AnswerDoubt(0, TEXT("baru")));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLLampTest, "LastLight.Lamps", Flags)
bool FLLLampTest::RunTest(const FString&)
{
	FLLLamps L;
	TestFalse(TEXT("빈 수레에서는 못 든다"), L.Take());
	TestTrue(TEXT("싣기"), L.Load()); TestFalse(TEXT("가득 차면 더 못 싣는다"), L.Load());
	TestFalse(TEXT("안 들고는 못 세운다"), L.Plant());
	for (int32 i = 0; i < FLLLamps::Slots; ++i)
	{
		if (!L.Cart) L.Load();
		TestTrue(TEXT("든다"), L.Take()); TestFalse(TEXT("두 개는 못 든다"), L.Take());
		TestFalse(TEXT("세우기 전에는 못 켠다"), L.Light());
		TestTrue(TEXT("세운다"), L.Plant()); TestTrue(TEXT("켠다"), L.Light());
	}
	TestTrue(TEXT("다 켰다"), L.IsDone()); TestEqual(TEXT("두 번 날랐다"), L.Trips, 2);
	TestFalse(TEXT("더 세울 곳이 없다"), L.Plant() || L.Light());

	L.Dusk(); TestEqual(TEXT("세 병이면 앞쪽 네 개"), L.Count(ELLLamp::Lit), 4); TestEqual(TEXT("남는 기름 없음"), L.Oil, 0);
	TestFalse(TEXT("서 있는 것은 못 태운다"), L.Burn());
	L.Hear(TEXT("peel")); L.Hear(TEXT("peel")); L.Hear(TEXT("shoe"));
	TestFalse(TEXT("서 있는 것은 부름에 답하지 않는다"), L.Call(TEXT("peel")));
	for (int32 i = 0; i < 3; ++i) L.Strip();
	TestFalse(TEXT("더 뗄 것이 없다"), L.Strip());

	FLLLamps B = L; TestTrue(TEXT("태운다"), B.Burn());
	TestEqual(TEXT("그 밤에 길이 다 켜진다"), B.Count(ELLLamp::Lit), 16); TestEqual(TEXT("아홉 병에서 세 구간"), B.Oil, 6);
	TestFalse(TEXT("태운 사람은 부를 수 없다"), B.Call(TEXT("peel")) || B.Bring() || B.Leave(false));
	B.NextDay(); TestEqual(TEXT("다음 날도 길이 켜진다"), B.Count(ELLLamp::Lit), 16);

	FLLLamps C = L; TestFalse(TEXT("모르는 말로는 못 부른다"), C.Call(TEXT("debt")));
	TestTrue(TEXT("첫 부름"), C.Call(TEXT("peel"))); TestFalse(TEXT("같은 말은 한 번"), C.Call(TEXT("peel"))); TestFalse(TEXT("한 마디로는 모자라다"), C.Bring());
	TestTrue(TEXT("둘째 부름"), C.Call(TEXT("shoe"))); TestFalse(TEXT("손을 내민 사람은 못 태운다"), C.Burn()); TestTrue(TEXT("데려온다"), C.Bring());
	C.NextDay(); TestEqual(TEXT("길은 어둡다"), C.Count(ELLLamp::Lit), 0);
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLRaidTest, "LastLight.Raid", Flags)
bool FLLRaidTest::RunTest(const FString&)
{
	// 거미만 쫓는다: 묶지만 방울은 멀어진다
	FLLRaid A;
	TestFalse(TEXT("방울 전에는 보낼 곳이 없다"), A.Send(0));
	for (int32 i = 0; i < 3; ++i) A.Hook();
	TestFalse(TEXT("셋째 바퀴까지는 조용하다"), A.bBells);
	A.Hook(); TestTrue(TEXT("넷째 바퀴에 방울이 울린다"), A.BellsOn());
	for (int32 i = 0; i < 4; ++i) A.Hook();
	TestTrue(TEXT("여덟째 바퀴에 묶인다"), A.Spider == ELLSpider::Bound);
	TestFalse(TEXT("묶인 뒤에는 더 걸 바퀴가 없다"), A.Hook() || A.Flee());
	A.Tick(FLLRaid::BellFor + 1);
	TestTrue(TEXT("아무도 안 가면 멀어진다"), A.Porters[0].State == ELLPorter::Faded && A.Porters[1].State == ELLPorter::Faded);
	TestFalse(TEXT("멀어진 뒤에는 찾을 수 없다"), A.Reach(0, false));
	A.Home(); TestEqual(TEXT("데려온 사람 없음"), A.SavedCount(), 0);

	// 보란을 나눈다: 보란이 맡은 사람은 소리가 끊겨도 찾는다
	FLLRaid B;
	for (int32 i = 0; i < 4; ++i) B.Hook();
	TestTrue(TEXT("보란을 보낸다"), B.Send(1)); TestFalse(TEXT("보란은 하나다"), B.Send(0));
	TestFalse(TEXT("보란이 간 쪽은 내가 잡지 않는다"), B.Reach(1, false));
	TestFalse(TEXT("보란은 보낸 곳에만 간다"), B.Reach(0, true));
	B.Tick(FLLRaid::BellFor + 1);
	TestTrue(TEXT("보란이 가는 쪽은 남는다"), B.Porters[1].State == ELLPorter::Out);
	TestTrue(TEXT("안 간 쪽은 멀어진다"), B.Porters[0].State == ELLPorter::Faded);
	TestTrue(TEXT("보란이 닿는다"), B.Reach(1, true));
	B.Hit(true); B.Hit(true); TestTrue(TEXT("두 번 막으면 다친다"), B.BoranHurt());
	B.Home(); TestTrue(TEXT("보란이 업어 왔다"), B.IsSafe(TEXT("pau")) && B.Porters[1].bByBoran);
	TestTrue(TEXT("붙드는 사람이 없던 거미는 그대로다"), B.Spider == ELLSpider::Loose);

	// 내가 방울로 간다: 거미는 달아난다. 쓰러지면 따라오던 사람은 거기 남는다.
	FLLRaid C;
	for (int32 i = 0; i < 4; ++i) C.Hook();
	TestTrue(TEXT("내가 닿는다"), C.Reach(0, false)); TestFalse(TEXT("두 번 데려오지 않는다"), C.Reach(0, false));
	TestTrue(TEXT("달아난다"), C.Flee()); TestFalse(TEXT("달아난 거미에는 못 건다"), C.Hook());
	FLLRaid E = C;
	TestTrue(TEXT("등 밑에 앉힌다"), C.Settle(0)); C.Home(); TestTrue(TEXT("연호가 돌아왔다"), C.IsSafe(TEXT("yeonho")) && !C.Porters[0].bByBoran);
	E.Fall(); TestTrue(TEXT("업혀 오면 손이 모자라다"), E.Porters[0].State == ELLPorter::Faded);
	TestFalse(TEXT("하루가 끝나면 아무것도 안 바뀐다"), E.Hook() || E.Reach(1, false));
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLSaveTest, "LastLight.Save", Flags)
bool FLLSaveTest::RunTest(const FString&)
{
	FLLLamps L;
	for (int32 i = 0; i < FLLLamps::Slots; ++i) { if (!L.Cart) L.Load(); L.Take(); L.Plant(); L.Light(); }
	L.Dusk(); L.Hear(TEXT("peel")); L.Hear(TEXT("shoe"));
	for (int32 i = 0; i < 3; ++i) L.Strip();
	L.Call(TEXT("peel")); L.Call(TEXT("shoe")); L.Bring();
	FLLSave S; S.Day = 3; S.Seed = 77; S.BendFrom = 40000; S.BendAmp = -950; S.bLookedBack = true; S.JournalFile = TEXT("x.jsonl"); S.Rules = L;
	const FString Text = S.ToString();
	FLLSave R; FString Err;
	TestTrue(TEXT("읽는다"), R.FromString(Text, Err));
	TestEqual(TEXT("날짜"), R.Day, 3); TestEqual(TEXT("씨앗"), R.Seed, 77); TestEqual(TEXT("길의 휨"), R.BendAmp, -950.f); TestTrue(TEXT("돌아봄"), R.bLookedBack);
	TestTrue(TEXT("등 상태"), R.Rules.State == L.State); TestEqual(TEXT("기름"), R.Rules.Oil, L.Oil); TestEqual(TEXT("날라 온 횟수"), R.Rules.Trips, 2);
	TestTrue(TEXT("처분"), R.Rules.Fate == ELLFate::Called);
	TestTrue(TEXT("어둠에 울린 대답도 남는다"), R.Rules.Answered == L.Answered && R.Rules.Known == L.Known);
	TestEqual(TEXT("다시 써도 같다"), R.ToString(), Text);

	FLLSave Keep = R;
	TestFalse(TEXT("깨진 파일"), R.FromString(TEXT("{\"version\":1,"), Err));
	TestFalse(TEXT("등이 모자란 파일"), R.FromString(Text.Replace(TEXT("\"lamps\":[2,"), TEXT("\"lamps\":[")), Err));
	TestFalse(TEXT("다른 형식"), R.FromString(Text.Replace(TEXT("\"version\":1"), TEXT("\"version\":9")), Err));
	TestFalse(TEXT("이튿날인데 처분이 있다"), R.FromString(Text.Replace(TEXT("\"day\":3"), TEXT("\"day\":2")), Err));
	TestEqual(TEXT("실패하면 손대지 않는다"), R.ToString(), Keep.ToString());
	return true;
}

IMPLEMENT_SIMPLE_AUTOMATION_TEST(FLLVoiceAssetTest, "LastLight.VoiceAssets", Flags)
bool FLLVoiceAssetTest::RunTest(const FString&)
{
	FLLStory S; FString Err; if (!S.Load(Err)) { AddError(Err); return false; }
	int32 N = 0;
	auto Has = [&](const FString& Who, const FString& T)
	{
		if (T.IsEmpty() || T.StartsWith(TEXT("("))) return;
		++N; const FString Id = FLLStory::VoiceId(Who, T);
		if (!LoadObject<USoundWave>(nullptr, *FString::Printf(TEXT("/Game/Voice/%s.%s"), *Id, *Id))) AddError(TEXT("음성 없음: ") + T);
	};
	for (const auto& P : S.Facts) { Has(P.Value.Who, P.Value.True); Has(P.Value.Who, P.Value.Again); Has(P.Value.Who, P.Value.Fake); Has(P.Value.RecapBy, P.Value.Recap); }
	for (const auto& P : S.Road)
	{
		for (const FString& T : P.Value.Far) Has(P.Key, T); for (const FString& T : P.Value.Taken) Has(P.Key, T); for (const FString& T : P.Value.Walk) Has(P.Key, T);
		for (const FString& T : {P.Value.Glare, P.Value.GlareFake, P.Value.TakenFake, P.Value.Left, P.Value.Doubt, P.Value.DoubtOk, P.Value.DoubtBad, P.Value.DoubtFake}) Has(P.Key, T);
	}
	for (const FLLEvening& E : S.Evenings) for (const auto& P : E.Who) for (const FLLLine& L : P.Value) Has(L.Speaker, L.Text);
	for (const auto& P : S.Home) for (const FLLLine& L : P.Value) Has(L.Speaker, L.Text);
	for (const FLLLine& L : S.Rescue) Has(L.Speaker, L.Text);
	TMap<FString, TArray<FLLLine>> Book;
	if (!S.LoadRoad(Book, Err)) { AddError(Err); return false; }
	for (const auto& P : S.Facts) Has(P.Value.Who, P.Value.True);
	for (const auto& P : Book) for (const FLLLine& L : P.Value) if (!L.Speaker.IsEmpty()) Has(L.Speaker, L.Text);
	AddInfo(FString::Printf(TEXT("음성 확인 %d줄"), N));
	return N > 100;
}
#endif
